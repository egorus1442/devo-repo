import type { AgentContext, QuestionReply } from '@office/agent-sdk';
import { addOpen, analyzeAnswer, applyAnalysis, factualPart, wantsDraft, type Hit } from './analyze.js';
import { DRAFT_OPTION, formulate, UNKNOWN_OPTION } from './ask.js';
import { editsAsRequest, ingestFiles, isTzCandidate, restoreTz, searchDocs, stateFromPrevious } from './documents.js';
import { completenessReport, generateDocument, metricGaps } from './generate.js';
import { asksForbidden, FORBIDDEN_REPLY, isUnknownAnswer, type GuardFinding } from './guard.js';
import { checklistItem } from './knowledge/index.js';
import { DEVELOPER_REASON, followupPool, MAX_CLARIFY, nextStep } from './nextStep.js';
import { diffStates, openQuestionsTable, writeVersionFiles } from './render/index.js';
import {
  closeRemainingAsOpen,
  followupProgress,
  initState,
  isBlockerSection,
  isItemClosed,
  loadState,
  progressPercent,
  refreshSections,
  nextId,
  saveState,
} from './state.js';
import { SECTION_TITLES, type DocMeta, type InterviewState, type Turn } from './types.js';

export interface TzInput {
  task: string;
  materials?: string[];
  previous?: string;
}

export type TzOutput = {
  status: 'Черновик' | 'Подтверждено';
  version: string;
  markdown: string;
  summary: string;
  openQuestions: string;
  tzPdf?: string;
  tzDocx?: string;
  tzMd?: string;
  changelog?: string;
};

export const CONFIRM_OPTION = 'Подтверждаю';
export const EDIT_OPTION = 'Нужны правки';
const PLACEHOLDER = 'Или напишите свой ответ…';
const DEGRADED_NOTE = 'Языковая модель сейчас не отвечает, поэтому записываю ваши ответы как есть.';

const CONFIRM_RE = /^(?:да[,!.\s]+)?(?:подтверждаю|подтверждено|утверждаю)[.!\s]*$/iu;

/** Подтверждение — только явное «Подтверждаю» (ТЗ 6.2): «Подтверждаю, но поправьте…» — это правки. */
export function isConfirm(answer: string): boolean {
  return CONFIRM_RE.test(answer.trim());
}

async function ask(ctx: AgentContext, turn: Turn): Promise<QuestionReply> {
  return ctx.askQuestions(
    [{ id: 'answer', question: turn.question, options: turn.options, required: false, placeholder: PLACEHOLDER }],
    { prompt: turn.prompt || undefined },
  );
}

function author(ctx: AgentContext): string {
  return ctx.user.name?.trim() || 'Заказчик';
}

/** Состояние для служебного блока MD: без ленты чата и ходов, чтобы файл не разрастался. */
function snapshot(state: InterviewState): InterviewState {
  return { ...state, chat: [], turns: [], doc: undefined, draftMarkdown: undefined, lastReleased: undefined, lastHits: undefined, upload: undefined };
}

/** Выпуск версии: черновик vN+1 по фактам или подтверждённая итоговая vN (перерисовка без модели). */
async function release(ctx: AgentContext, state: InterviewState, final: boolean): Promise<void> {
  const date = new Date().toISOString();
  if (final) {
    state.history.push({ version: state.version, date, author: author(ctx), changes: ['Подтверждено заказчиком'] });
  } else {
    ctx.progress(95, 'Собираю черновик ТЗ');
    const generated = await generateDocument(ctx, state);
    if (!generated.usedModel) {
      state.note = [state.note, 'Языковая модель сейчас недоступна, поэтому черновик собран из ваших ответов почти дословно.'].filter(Boolean).join(' ');
    }
    const prev = state.lastReleased ? ({ ...state, ...state.lastReleased } as InterviewState) : null;
    state.version += 1;
    state.doc = generated.doc;
    state.history.push({ version: state.version, date, author: author(ctx), changes: diffStates(prev, state) });
  }
  const meta: DocMeta = { status: final ? 'Подтверждено' : 'Черновик', version: state.version, date, author: author(ctx) };
  const files = await writeVersionFiles(ctx.files, state.doc!, meta, snapshot(state));
  state.files = { md: files.md, docx: files.docx, pdf: files.pdf, changelog: files.changelog };
  state.draftMarkdown = files.markdown;
  if (!final) {
    state.lastReleased = structuredClone({
      facts: state.facts,
      openQuestions: state.openQuestions,
      contradictions: state.contradictions,
      version: state.version,
      history: state.history,
    });
  }
  state.chat.push({
    role: 'system',
    text: final ? `ТЗ подтверждено: итоговая версия v${state.version} (${files.md}).` : `Черновик v${state.version} готов: ${files.md}.`,
    files: [files.md, files.docx, files.pdf],
    draftVersion: state.version,
  });
  ctx.log(`${final ? 'Итог' : 'Черновик'} v${state.version}: ${completenessReport(state)}`);
}

/** Краткое содержание для реплики: без Markdown (реплика — обычный текст), обрезано по концу предложения. */
export function briefSummary(md: string, max = 600): string {
  const text = md.replace(/\*\*|__/g, '').replace(/\n{2,}/g, '\n').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'));
  return `${end > max * 0.5 ? cut.slice(0, end + 1) : cut.trimEnd()} …`;
}

/** Реплика проверки: что собрано и пробелы, краткое содержание. */
function reviewTurn(state: InterviewState): Omit<Turn, 'round'> {
  const note = state.note ? `${state.note}\n\n` : '';
  state.note = undefined;
  const summary = briefSummary(state.doc?.summary ?? '');
  return {
    kind: 'review',
    prompt: `${note}Черновик v${state.version} готов: ${state.files?.md}. ${completenessReport(state)} Правки можно написать своими словами или приложить исправленный файл.${summary ? `\n\nКоротко: ${summary}` : ''}`,
    question: 'Проверьте черновик. Всё верно?',
    options: [CONFIRM_OPTION, EDIT_OPTION],
  };
}

/** Ход для действия, выбранного при разборе прошлого ответа (проверка черновика, правки, подтверждение загрузки). */
function actionTurn(state: InterviewState): Omit<Turn, 'round'> | null {
  const next = state.next;
  if (!next) return null;
  switch (next.kind) {
    case 'review':
      return reviewTurn(state);
    case 'review_what':
      return { kind: 'review_what', prompt: '', question: 'Что поправить? Напишите своими словами, что изменить, добавить или убрать.', options: [] };
    case 'review_clarify':
      return { kind: 'review_clarify', prompt: 'Хочу правильно понять правку.', question: next.question, options: [] };
    case 'confirm_previous':
      return {
        kind: 'confirm_previous',
        prompt: next.summary,
        question: 'Продолжаем с этой версии?',
        options: ['Да, продолжаем', 'Нет, начать заново'],
      };
    case 'confirm_upload':
      return {
        kind: 'confirm_upload',
        prompt: `В файле ${state.upload?.file} нашёл изменения:\n${(state.upload?.changes ?? []).slice(0, 15).map((c) => `- ${c}`).join('\n')}`,
        question: 'Применить эти изменения?',
        options: ['Применить', 'Не применять'],
      };
    default:
      return null;
  }
}

/** Файлы из ответа: исправленное ТЗ этого агента ждёт подтверждения, остальное уходит в документы. */
async function handleFiles(ctx: AgentContext, state: InterviewState, files: string[]): Promise<void> {
  const materials: string[] = [];
  for (const name of files) {
    if (isTzCandidate(name) && !state.upload) {
      const restored = await restoreTz(ctx, name);
      if (restored) {
        const candidate = { ...state, facts: restored.facts, openQuestions: restored.openQuestions } as InterviewState;
        const changes = restored.edits.length > 0 ? restored.edits : diffStates(state, candidate);
        if (changes.length > 0) {
          state.upload =
            restored.edits.length > 0
              ? { file: name, changes }
              : { file: name, changes, facts: restored.facts, openQuestions: restored.openQuestions };
          state.next = { kind: 'confirm_upload' };
        } else {
          state.chat.push({ role: 'system', text: `В файле ${name} изменений относительно текущей версии нет.` });
        }
        continue;
      }
    }
    materials.push(name);
  }
  const note = await ingestFiles(ctx, state, materials);
  if (note) state.chat.push({ role: 'system', text: note });
}

/** Правки к черновику: модель переводит текст в изменения фактов; при неясности — один уточняющий вопрос. */
async function applyEdits(ctx: AgentContext, state: InterviewState, turn: Turn, text: string, allowClarify: boolean): Promise<void> {
  const hits = await searchDocs(ctx, state, text);
  const analysis = await analyzeAnswer(ctx, state, turn, text, hits, 'edit');
  if (analysis.needsClarification && allowClarify) {
    state.next = { kind: 'review_clarify', question: analysis.needsClarification };
    return;
  }
  applyAnalysis(state, turn, text, hits, analysis);
  state.draftRequested = false;
  state.next = { kind: 'release' };
}

async function processInterviewTurn(ctx: AgentContext, state: InterviewState, turn: Turn, answer: string, skipped: boolean): Promise<void> {
  const section = turn.section ?? 'problem';
  const sectionState = state.sections[section];
  const termTurn = turn.itemKey?.startsWith('term:');
  const contradictionTurn = turn.kind === 'contradiction';

  if (answer === DRAFT_OPTION || wantsDraft(answer)) state.draftRequested = true;
  const unknown = skipped || answer === UNKNOWN_OPTION || answer === DRAFT_OPTION || isUnknownAnswer(answer);
  state.skipStreak = skipped ? state.skipStreak + 1 : 0;

  if (unknown) {
    state.lastVague = false;
    const item = turn.itemKey ? checklistItem(turn.itemKey) : undefined;
    const reason = skipped ? 'Заказчик пропустил вопрос' : 'Заказчик пока не знает ответа';
    if (item) addOpen(state, { section: item.section, itemKey: item.key, text: item.title, blocker: isBlockerSection(item.section), reason });
    else if (termTurn) addOpen(state, { section, text: `Что для бизнеса означает «${turn.itemKey!.slice(5)}»`, blocker: false, reason });
    else if (contradictionTurn) addOpen(state, { section, text: turn.question, blocker: false, reason: 'Противоречие не снято' });
    sectionState.clarifyStreak = 0;
    return;
  }

  const hits: Hit[] = await searchDocs(ctx, state, `${turn.question}\n${answer}`);
  state.lastHits = hits;
  const analysis = await analyzeAnswer(ctx, state, turn, answer, hits);
  applyAnalysis(state, turn, answer, hits, analysis);
  if (termTurn || contradictionTurn) state.lastVague = false;
  for (const c of analysis.contradictions) ctx.log(`Противоречие: «${c.a.slice(0, 80)}» / «${c.b.slice(0, 80)}»`);
  if (analysis.degraded && !state.chat.some((m) => m.text.includes(DEGRADED_NOTE))) {
    state.note = [state.note, DEGRADED_NOTE].filter(Boolean).join(' ');
  }

  if (contradictionTurn) {
    const id = turn.itemKey!.slice('contradiction:'.length);
    const c = state.contradictions.find((x) => x.id === id);
    if (c && c.status === 'open') {
      c.status = 'resolved';
      c.resolution = answer.slice(0, 300);
    }
  }
  if (turn.kind === 'clarify' && !termTurn && analysis.vague && sectionState.clarifyStreak >= MAX_CLARIFY) {
    const item = turn.itemKey ? checklistItem(turn.itemKey) : undefined;
    if (item) addOpen(state, { section: item.section, itemKey: item.key, text: item.title, blocker: isBlockerSection(item.section), reason: 'Ответ остался общим после уточнений' });
    state.lastVague = false;
    sectionState.clarifyStreak = 0;
  }
}

/**
 * Ответ на открытый вопрос этапа разбора: внятный ответ снимает вопрос и становится фактом, «не знаю» и
 * пропуск оставляют его в таблице. Повторно вопрос не задаётся; новые вопросы из ответа идут в таблицу.
 */
async function processFollowup(ctx: AgentContext, state: InterviewState, turn: Turn, answer: string, skipped: boolean): Promise<void> {
  if (state.followup && turn.openId && !state.followup.asked.includes(turn.openId)) state.followup.asked.push(turn.openId);
  if (answer === DRAFT_OPTION || wantsDraft(answer)) state.draftRequested = true;
  state.skipStreak = 0;
  state.lastVague = false;
  if (skipped || answer === UNKNOWN_OPTION || answer === DRAFT_OPTION || isUnknownAnswer(answer)) return;

  const hits: Hit[] = await searchDocs(ctx, state, `${turn.question}\n${answer}`);
  state.lastHits = hits;
  const before = state.facts.length;
  const open = state.openQuestions.find((q) => q.id === turn.openId);
  const analysis = await analyzeAnswer(ctx, state, turn, answer, hits);
  applyAnalysis(state, turn, answer, hits, analysis);
  state.lastVague = false;

  if (!open) return;
  if (analysis.vague) {
    open.reason = `Ответ неполный: «${answer.slice(0, 150)}»`;
    if (!state.openQuestions.includes(open)) state.openQuestions.push(open);
    return;
  }
  const asIs = factualPart(answer);
  const changed = state.facts.length > before || analysis.updates.length > 0;
  if (!changed && !asIs) return;
  if (!changed) state.facts.push({ id: nextId('f', state.facts), section: open.section, itemKey: open.itemKey, text: asIs.slice(0, 500), source: 'dialog' });
  if (open.factId) state.facts = state.facts.filter((f) => f.id !== open.factId);
  state.openQuestions = state.openQuestions.filter((q) => q.id !== open.id);
}

/** Вместо ответа заказчик спросил о сроках или цене: после объяснения пункт задаётся ещё раз, но только один раз. */
function reaskAfterForbidden(state: InterviewState, turn: Turn, answer: string): void {
  if (turn.kind !== 'item' || !turn.itemKey || !turn.section || state.lastVague) return;
  if (factualPart(answer) || isItemClosed(state, turn.itemKey)) return;
  if (state.turns.filter((t) => t.itemKey === turn.itemKey).length > 1) return;
  const section = state.sections[turn.section];
  section.askedKeys = section.askedKeys.filter((k) => k !== turn.itemKey);
}

async function processTurn(ctx: AgentContext, state: InterviewState, turn: Turn, reply: QuestionReply): Promise<void> {
  const answer = (reply.answers.answer ?? reply.comment ?? '').trim();
  const skipped = reply.skipped && !answer;
  if (reply.files?.length) await handleFiles(ctx, state, reply.files);

  const forbidden = asksForbidden(answer);
  if (forbidden.length > 0) {
    for (const kind of forbidden) {
      addOpen(state, { section: turn.section ?? 'problem', text: FORBIDDEN_REPLY[kind].question, blocker: false, reason: DEVELOPER_REASON });
    }
    state.note = forbidden.map((k) => FORBIDDEN_REPLY[k].note).join(' ');
  }

  const uploadPending = state.next?.kind === 'confirm_upload';
  switch (turn.kind) {
    case 'item':
    case 'clarify':
    case 'contradiction':
      await processInterviewTurn(ctx, state, turn, answer, skipped);
      if (forbidden.length > 0) reaskAfterForbidden(state, turn, answer);
      break;
    case 'followup':
      await processFollowup(ctx, state, turn, answer, skipped);
      break;
    case 'review':
      if (uploadPending) break;
      if (isConfirm(answer)) {
        await release(ctx, state, true);
        state.status = 'confirmed';
        state.ended = 'confirmed';
        state.next = undefined;
      } else if (skipped || (!answer && !reply.files?.length)) state.ended = 'draft';
      else if (answer === EDIT_OPTION || !answer) state.next = { kind: 'review_what' };
      else await applyEdits(ctx, state, turn, answer, true);
      break;
    case 'review_what':
      if (uploadPending) break;
      if (skipped || !answer) state.ended = 'draft';
      else await applyEdits(ctx, state, turn, answer, true);
      break;
    case 'review_clarify':
      if (skipped || !answer) state.ended = 'draft';
      else await applyEdits(ctx, state, turn, answer, false);
      break;
    case 'confirm_previous':
      if (/^нет/iu.test(answer)) {
        const fresh = initState(state.task);
        Object.assign(state, { ...fresh, chat: state.chat, turns: state.turns, round: state.round, started: state.started, ingested: state.ingested, previousLoaded: true, next: undefined });
      } else {
        // Ручные правки файла и задача из входа — правки к прежней версии; дальше интервью по незакрытым пунктам и новый черновик.
        const request = [
          state.next?.kind === 'confirm_previous' ? state.next.editsRequest : undefined,
          state.task.trim().split(/\s+/).length >= 3 ? state.task : undefined,
        ].filter(Boolean);
        if (request.length > 0) await applyEdits(ctx, state, { ...turn, kind: 'review' }, request.join('\n\n'), false);
        state.next = undefined;
      }
      break;
    case 'confirm_upload': {
      const upload = state.upload;
      state.upload = undefined;
      state.next = state.status === 'review' ? { kind: 'review' } : undefined;
      if (upload && !/^не\s/iu.test(answer) && !skipped) {
        if (upload.facts) {
          state.facts = upload.facts;
          state.openQuestions = upload.openQuestions ?? state.openQuestions;
          state.next = { kind: 'release' };
        } else {
          await applyEdits(ctx, state, turn, editsAsRequest(upload.file, upload.changes), false);
        }
      }
      break;
    }
  }
  refreshSections(state, turn.section);
}

/** Заголовок текущего хода: его показывают веб-UI и Telegram над вопросом. */
export function turnTitle(state: InterviewState, turn: Turn): string {
  if (turn.kind === 'followup') {
    const p = followupProgress(state);
    const section = turn.section ? ` · ${SECTION_TITLES[turn.section]}` : '';
    return p ? `Открытый вопрос ${Math.min(p.done + (turn.processed ? 0 : 1), p.total)} из ${p.total}${section}` : `Открытый вопрос${section}`;
  }
  if (turn.kind === 'review' || turn.kind === 'review_what' || turn.kind === 'review_clarify' || turn.kind === 'confirm_upload') {
    return `Проверка черновика v${state.version}`;
  }
  if (turn.kind === 'confirm_previous') return 'Прежняя версия ТЗ';
  const n = state.turns.filter((t) => t.kind === 'item' || t.kind === 'clarify' || t.kind === 'contradiction').indexOf(turn) + 1;
  const section = turn.section ? ` · ${SECTION_TITLES[turn.section]}` : '';
  return `Вопрос ${n || turn.round + 1}${section}`;
}

function chatForTurn(state: InterviewState, turn: Turn) {
  return { role: 'agent' as const, title: turnTitle(state, turn), text: turn.prompt, question: turn.question, options: turn.options };
}

function output(state: InterviewState): TzOutput {
  return {
    status: state.ended === 'confirmed' ? 'Подтверждено' : 'Черновик',
    version: `v${state.version}`,
    markdown: state.draftMarkdown ?? '',
    summary: state.doc?.summary ?? '',
    openQuestions: openQuestionsTable(state),
    tzPdf: state.files?.pdf,
    tzDocx: state.files?.docx,
    tzMd: state.files?.md,
    changelog: state.files?.changelog,
  };
}

/**
 * Интервью целиком на состоянии (ТЗ 2.2): после перезапуска обработанные ходы проигрываются заново —
 * SDK возвращает сохранённые ответы, модель не вызывается; дальше цикл продолжается с того же места.
 */
export async function runInterview(input: TzInput, ctx: AgentContext): Promise<TzOutput> {
  const task = (input.task ?? '').trim();
  const materials = (input.materials ?? []).filter((n) => typeof n === 'string' && n);
  let state = (await loadState(ctx)) ?? initState(task);

  if (input.previous && !state.previousLoaded) {
    const restored = await restoreTz(ctx, input.previous);
    if (restored) {
      state = stateFromPrevious(task, restored);
      const blockers = restored.openQuestions.filter((q) => q.blocker).length;
      const edits = restored.edits.length
        ? `\nВ тексте файла есть ручные правки, учту их:\n${restored.edits.slice(0, 15).map((e) => `- ${e}`).join('\n')}`
        : '';
      state.next = {
        kind: 'confirm_previous',
        summary: `Загрузил прежнюю версию v${restored.version}: фактов ${restored.facts.length}, открытых вопросов ${restored.openQuestions.length}${blockers ? ` (блокеров ${blockers})` : ''}.${edits}`,
        ...(restored.edits.length ? { editsRequest: editsAsRequest(input.previous, restored.edits) } : {}),
      };
    } else {
      state.previousLoaded = true;
      materials.push(input.previous);
      state.chat.push({ role: 'system', text: `В файле ${input.previous} не нашёл ТЗ этого агента — прочитаю его как материал.` });
    }
  }
  if (!state.started) {
    state.chat.unshift({ role: 'user', text: task, files: materials.length ? materials : undefined });
    const note = await ingestFiles(ctx, state, materials);
    if (note) state.chat.push({ role: 'system', text: note });
    state.started = true;
    await saveState(ctx, state);
  }

  for (const turn of state.turns) {
    if (!turn.processed) break;
    await ask(ctx, turn);
  }

  const findings: GuardFinding[] = [];
  while (!state.ended) {
    let turn = state.turns.find((t) => !t.processed);
    if (!turn) {
      if (state.next?.kind === 'release') {
        await release(ctx, state, false);
        state.status = 'review';
        state.next = { kind: 'review' };
        await saveState(ctx, state);
        continue;
      }
      let draft = actionTurn(state);
      if (!draft) {
        const step = nextStep(state);
        if (step.kind === 'draft') {
          const reasons = {
            complete: 'Заказчик не дал ответа по пункту',
            requested: 'Заказчик попросил собрать черновик',
            skipped: 'Заказчик пропустил вопросы и попросил собрать черновик с тем, что есть',
            limit: 'Интервью остановлено по числу вопросов',
          };
          closeRemainingAsOpen(state, reasons[step.reason]);
          if (step.reason === 'complete' && !state.followup) {
            metricGaps(state);
            state.followup = { pool: followupPool(state), asked: [] };
            if (state.followup.pool.length > 0) {
              const n = state.followup.pool.length;
              state.note = `Все разделы пройдены. Осталось открытых вопросов: ${n}. Пройдёмся по ним, чтобы в ТЗ было меньше пробелов; что не прояснится, уйдёт в таблицу открытых вопросов.`;
              ctx.log(`Этап открытых вопросов: ${n}`);
              await saveState(ctx, state);
              continue;
            }
          }
          state.next = { kind: 'release' };
          continue;
        }
        const query = step.kind === 'item' ? `${step.item.title}. ${step.item.question}` : step.kind === 'contradiction' ? `${step.contradiction.a} ${step.contradiction.b}` : state.task;
        const hits = await searchDocs(ctx, state, query);
        const q = await formulate(ctx, state, step, hits, findings);
        if (step.kind === 'item') {
          state.sections[step.item.section].askedKeys.push(step.item.key);
          state.sections[step.item.section].clarifyStreak = 0;
        } else if (step.kind === 'clarify' && step.reason === 'vague') {
          state.sections[step.section].clarifyStreak += 1;
        } else if (step.kind === 'clarify' && step.term) {
          state.askedTerms.push(step.term);
          state.pendingTerm = undefined;
          q.itemKey = `term:${step.term}`;
        }
        state.lastVague = false;
        draft = q;
        refreshSections(state, q.section);
      }
      turn = { ...draft, round: state.round };
      state.round += 1;
      state.turns.push(turn);
      state.chat.push(chatForTurn(state, turn));
      ctx.log(`Ход ${turn.round + 1}: ${turn.kind}${turn.section ? `, раздел ${turn.section}` : ''}${turn.itemKey ? `, пункт ${turn.itemKey}` : ''}`);
      for (const f of findings.splice(0)) ctx.log(`Из реплики убрано (${f.kind}): ${f.text.slice(0, 160)}`);
      await saveState(ctx, state);
    }

    ctx.progress(progressPercent(state), turnTitle(state, turn));
    const reply = await ask(ctx, turn);
    turn.answer = (reply.answers.answer ?? reply.comment ?? '').trim();
    turn.skipped = reply.skipped && !turn.answer;
    turn.files = reply.files;
    state.chat.push({ role: 'user', text: turn.skipped ? 'Пропущено' : turn.answer, files: reply.files?.length ? reply.files : undefined });

    await processTurn(ctx, state, turn, reply);
    turn.processed = true;
    if (state.ended === 'draft') state.chat.push({ role: 'system', text: `Остановились на черновике v${state.version}.` });
    await saveState(ctx, state);
  }

  ctx.progress(100, state.ended === 'confirmed' ? 'ТЗ подтверждено' : 'Черновик готов');
  return output(state);
}
