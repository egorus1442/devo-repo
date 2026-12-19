import type { AgentContext } from '@office/agent-sdk';
import type { Hit } from './analyze.js';
import { hitsPrompt } from './documents.js';
import { cleanAgentText, type GuardFinding } from './guard.js';
import { matchDomains, TECH_TERMS, WORDING_RULES } from './knowledge/index.js';
import { asString, asStringArray, chatJson } from './llmJson.js';
import { contradictionKey, interviewQuestionCount, SOFT_QUESTION_LIMIT, type Step } from './nextStep.js';
import { SECTION_TITLES, type InterviewState, type SectionId, type TurnKind } from './types.js';

export const UNKNOWN_OPTION = 'Не знаю, уточню позже';
export const DRAFT_OPTION = 'Собрать черновик по тому, что есть';
const MAX_MODEL_OPTIONS = 4;
const EXAMPLES_ITEM = 'data.examples';

export interface Question {
  kind: TurnKind;
  section?: SectionId;
  itemKey?: string;
  openId?: string;
  prompt: string;
  question: string;
  options: string[];
}

const SYSTEM = `Ты помогаешь заказчику (не технарю) составить техническое задание на ИИ-агента. Ты ведёшь интервью.
Сформулируй ОДИН следующий вопрос и верни JSON:
{"prompt": "короткая реплика перед вопросом, не больше двух предложений", "question": "один вопрос простым языком", "options": ["2–4 варианта ответа"]}
Правила:
- Один вопрос. Без технических терминов: заказчик не обязан знать, что такое API, RAG, вебхук.
- Варианты — короткие, конкретные, по задаче заказчика; если подходят подсказки из типовых сценариев, используй их как варианты, но не как факты.
- Каждый вариант — готовый ответ: нажатие кнопки сразу отправляет его. Нельзя варианты-обещания вроде «Опишу своими словами», «Другое», «Пришлю примеры», «Загружу файл», «Расскажу подробнее»: заказчик и так может написать свой ответ.
- Примеры обращений и входных данных, которые прислал заказчик, — это материал, который будущий агент обрабатывает, а не описание самого агента. Не спрашивай про системы, людей и процессы из примера: вопросы только про агента из задачи заказчика.
- Если в документах заказчика уже есть ответ, предложи его подтвердить: «В регламенте сказано …, так?» — и укажи источник в реплике.
- Не называй сроки разработки, цены, технологии и архитектуру и не обещай результатов.
- Не повторяй вопросы, на которые заказчик уже ответил.`;

function domainHints(state: InterviewState, section: SectionId): string {
  const domains = matchDomains(state.task, 2);
  const field = ({ scenarios: 'scenarios', boundaries: 'boundaries', data: 'data', integrations: 'integrations', metrics: 'metrics', escalation: 'escalation' } as const)[
    section as 'scenarios'
  ];
  if (!field || domains.length === 0) return '';
  return domains.map((d) => `${d.title}:\n${d[field].map((s) => `- ${s}`).join('\n')}`).join('\n');
}

function stepBrief(step: Exclude<Step, { kind: 'draft' }>): string {
  switch (step.kind) {
    case 'item':
      return `Раздел «${SECTION_TITLES[step.item.section]}». Нужно выяснить: ${step.item.title}. Пункт закрыт, если: ${step.item.doneWhen}. Пример вопроса: ${step.item.question}`;
    case 'clarify':
      if (step.reason === 'term') {
        return `Заказчик употребил термин «${step.term}». Выясни бизнес-смысл: что должно происходить для клиента или сотрудника.`;
      }
      return `Прошлый ответ по пункту «${step.item?.title ?? SECTION_TITLES[step.section]}» слишком общий. Задай уточняющий вопрос с конкретными вариантами.`;
    case 'contradiction':
      return `Есть противоречие: «${step.contradiction.a}» и «${step.contradiction.b}». Спроси, как правильно, предложи оба варианта.`;
    case 'queued':
      return `Задай этот вопрос: ${step.question}`;
    case 'open_question':
      return `Все разделы пройдены, теперь закрываем открытые вопросы ТЗ. Раздел «${SECTION_TITLES[step.question.section]}». Открытый вопрос: «${step.question.text}». Почему важно: ${step.question.reason}. Задай его заказчику простым языком с конкретными вариантами ответа; не повторяй дословно формулировку из ТЗ.`;
  }
}

function sectionOf(step: Exclude<Step, { kind: 'draft' }>): SectionId | undefined {
  if (step.kind === 'item') return step.item.section;
  if (step.kind === 'contradiction') return undefined;
  if (step.kind === 'open_question') return step.question.section;
  return step.section;
}

function asQuestion(text: string): string {
  const t = text.trim().replace(/^Уточнить:\s*/iu, '');
  return /\?$/.test(t) ? t : `Уточните, пожалуйста: ${t.replace(/[.!]+$/, '')}?`;
}

function fallbackQuestion(step: Exclude<Step, { kind: 'draft' }>): { prompt: string; question: string; options: string[] } {
  switch (step.kind) {
    case 'item':
      return { prompt: `Переходим к разделу «${SECTION_TITLES[step.item.section]}».`, question: step.item.question, options: [] };
    case 'clarify':
      if (step.reason === 'term') {
        const term = TECH_TERMS.find((t) => t.term === step.term);
        return { prompt: `Вы упомянули «${step.term}».`, question: term?.question ?? `Что должно происходить для клиента, когда работает «${step.term}»?`, options: [] };
      }
      return {
        prompt: 'Хочу уточнить, чтобы разработчик понял однозначно.',
        question: `Расскажите подробнее: ${step.item?.question ?? 'что именно вы имеете в виду?'}`,
        options: [],
      };
    case 'contradiction':
      return {
        prompt: 'Вижу расхождение.',
        question: `Как правильно: «${step.contradiction.a}» или «${step.contradiction.b}»?`,
        options: [step.contradiction.a.slice(0, 120), step.contradiction.b.slice(0, 120)],
      };
    case 'queued':
      return { prompt: '', question: step.question, options: step.options };
    case 'open_question':
      return { prompt: '', question: asQuestion(step.question.text), options: [] };
  }
}

/** Первый вопрос из текста; остальные — в очередь (ТЗ 4.3: один вопрос за ход). */
export function splitQuestions(text: string): { first: string; rest: string[] } {
  const parts = text.match(/[^?]+\?/g)?.map((s) => s.trim()) ?? [];
  if (parts.length <= 1) return { first: text.trim(), rest: [] };
  return { first: parts[0]!, rest: parts.slice(1).filter((q) => q.length > 10) };
}

/** Вариант-обещание («опишу сам», «пришлю файл») бесполезен: нажатие кнопки сразу отправляет его как ответ. */
const PROMISE_OPTION =
  /своими словами|(^|[\s(])(напишу|опишу|пришлю|загружу|приложу|расскажу|перескажу|покажу|отправлю)(?![а-яё])|могу (пере)?(сказать|рассказать|прислать|показать)|^(да,\s*)?(что-то\s+)?друг(ое|ая|ой)(?![а-яё])/i;

export function isPromiseOption(option: string): boolean {
  return PROMISE_OPTION.test(option.trim());
}

export function finalizeOptions(options: string[], state: InterviewState): string[] {
  const out: string[] = [];
  for (const o of options) {
    const t = o.trim().slice(0, 150);
    if (t && !isPromiseOption(t) && !out.some((x) => x.toLowerCase() === t.toLowerCase()) && t !== UNKNOWN_OPTION && t !== DRAFT_OPTION) out.push(t);
  }
  const result = out.slice(0, MAX_MODEL_OPTIONS);
  result.push(UNKNOWN_OPTION);
  const scenariosPassed = state.sections.scenarios.status === 'done' || state.sections.scenarios.status === 'open';
  if (scenariosPassed || interviewQuestionCount(state) >= SOFT_QUESTION_LIMIT) result.push(DRAFT_OPTION);
  return result;
}

export async function formulate(
  ctx: AgentContext,
  state: InterviewState,
  step: Exclude<Step, { kind: 'draft' }>,
  hits: Hit[],
  findings: GuardFinding[],
): Promise<Question> {
  const section = sectionOf(step);
  const itemKey =
    step.kind === 'item'
      ? step.item.key
      : step.kind === 'clarify'
        ? step.item?.key
        : step.kind === 'queued'
          ? step.itemKey
          : step.kind === 'open_question'
            ? step.question.itemKey
            : undefined;
  const kind: TurnKind =
    step.kind === 'item' || step.kind === 'queued' ? 'item' : step.kind === 'clarify' ? 'clarify' : step.kind === 'open_question' ? 'followup' : 'contradiction';

  let draft = fallbackQuestion(step);
  if (step.kind !== 'queued') {
    const lastAnswer = [...state.turns].reverse().find((t) => t.answer !== undefined);
    const lastIsExample = lastAnswer?.itemKey === EXAMPLES_ITEM;
    const facts = state.facts.filter((f) => f.itemKey !== EXAMPLES_ITEM).slice(-25);
    const examples = state.facts.filter((f) => f.itemKey === EXAMPLES_ITEM).slice(-5);
    const hints = section ? domainHints(state, section) : '';
    const wording = section === 'metrics' || section === 'acceptance' ? WORDING_RULES.slice(0, 4).map((r) => `- «${r.bad}» → «${r.good}»`).join('\n') : '';
    const user = [
      `Задача заказчика: ${state.task}`,
      facts.length ? `Уже известно:\n${facts.map((f) => `- ${f.text}`).join('\n')}` : '',
      examples.length
        ? `Примеры обращений, которые будет обрабатывать агент (это входные данные, а не требования к агенту; про их содержание не спрашивай):\n${examples.map((f) => `- ${f.text}`).join('\n')}`
        : '',
      state.ingested.length ? `Заказчик приложил документы: ${state.ingested.join(', ')}` : '',
      lastAnswer
        ? `Прошлый вопрос: ${lastAnswer.question}\nОтвет${lastIsExample ? ' (пример входных данных, не требование к агенту)' : ''}: ${lastAnswer.answer || '(пропущен)'}`
        : '',
      `Что нужно сейчас: ${stepBrief(step)}`,
      hints ? `Типовые варианты для похожих задач (только как варианты ответа, не факты):\n${hints}` : '',
      wording ? `Как формулировать измеримо:\n${wording}` : '',
      hits.length ? `Фрагменты документов заказчика:\n${hitsPrompt(hits)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const result = await chatJson(
      ctx.llm,
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: user },
      ],
      { model: 'smart', temperature: 0.4, maxTokens: 1500, signal: ctx.signal, retries: 2, complete: true },
    );
    if (result.ok) {
      const question = asString(result.value.question, 500);
      if (question) {
        draft = {
          prompt: asString(result.value.prompt, 400),
          question,
          options: asStringArray(result.value.options, 8, 150),
        };
      }
    } else {
      ctx.log(`Вопрос из чек-листа без модели: ${result.reason}`);
    }
  }

  const { first, rest } = splitQuestions(draft.question);
  if (rest.length > 0 && section) {
    state.queue.push(...rest.slice(0, 2).map((q) => ({ section, itemKey, question: q, options: [] })));
  }
  if (step.kind === 'queued') state.queue.shift();

  let note = state.note ? `${state.note} ` : '';
  state.note = undefined;
  if (step.kind === 'item' && step.item.section === 'data' && state.sections.data.askedKeys.length === 0 && state.ingested.length > 0) {
    note += `Из документов у меня уже есть: ${state.ingested.join(', ')}. `;
  }
  const prompt = [note.trim(), cleanAgentText(draft.prompt.trim(), findings)].filter(Boolean).join('\n');
  const question = cleanAgentText(first, findings) || fallbackQuestion(step).question;
  const options = finalizeOptions(
    draft.options.map((o) => cleanAgentText(o, findings)).filter(Boolean),
    state,
  );
  return {
    kind,
    section,
    itemKey: step.kind === 'contradiction' ? contradictionKey(step.contradiction.id) : itemKey,
    ...(step.kind === 'open_question' ? { openId: step.question.id } : {}),
    prompt,
    question,
    options,
  };
}
