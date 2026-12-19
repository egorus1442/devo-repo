import type { AgentContext, AgentLlm } from '@office/agent-sdk';
import { createBudget, formatDuration } from './budget';
import { runInvestigationGraph, stateToPlan } from './graph';
import { languageName, normalizeInput } from './input';
import { createRedactor } from './redact';
import { appendixSources, assembleReport, type ReportDoc } from './report/compose';
import { renderPdf } from './report/pdf';
import type { SearchProvider } from './search/types';
import { runSecretary } from './secretary';
import { fallbackReport, getNonSearchEvidence, writeReport, type WrittenReport } from './synthesis';
import type { ResearchPlan, Source, TaskSpec } from './types';

/** Всё, что зависит от среды: подменяется в тестах. */
export interface Deps {
  providers: SearchProvider[];
  /** Замечания о подключении сервисов (нет ключа, неизвестный формат; идут в ограничения запуска и в лог). */
  providerNotes: string[];
  /** Значения секретов — для санитизации вывода. */
  secretValues: string[];
  llm: AgentLlm;
  rng: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
}

export function realSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export function plural(n: number, forms: [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
  return forms[2];
}

const questionsWord = (n: number) => `${n} ${plural(n, ['вопрос', 'вопроса', 'вопросов'])}`;
const versionsWord = (n: number) => `${n} ${plural(n, ['версия', 'версии', 'версий'])}`;

export async function runResearch(
  input: { topic?: unknown; attachments?: unknown; depth?: unknown; languages?: unknown },
  ctx: AgentContext,
  deps: Deps,
): Promise<Record<string, unknown>> {
  const settings = normalizeInput(input);
  const redactor = createRedactor(deps.secretValues);
  const log = (text: string) => ctx.log(redactor.text(text));
  const progress = (percent: number, text: string) => ctx.progress(percent, redactor.text(text));
  const budget = createBudget(deps.now, ctx.signal);
  // Критичные ограничения идут в начало краткой сводки; остальные пометки — только в лог.
  const notices: string[] = [];
  const details: string[] = [...deps.providerNotes];

  // Шаг 2: Секретарь (разбор запроса и вложений, уточняющие вопросы при необходимости, сборка ТЗ).
  progress(5, 'Изучаю задачу и вложения');
  let spec: TaskSpec;
  try {
    spec = await runSecretary({ settings, ctx, llm: deps.llm, budget, progress });
  } catch {
    spec = {
      mode: 'overview',
      originalTopic: settings.topic,
      objective: settings.topic,
      knownFacts: [],
      attachments: [],
      clarifications: [],
      skippedClarification: false,
      assumptions: [],
      notes: ['Сбой на этапе Секретаря: задача передана напрямую.'],
    };
  }
  details.push(...spec.notes);
  log(
    `Секретарь: режим=${spec.mode === 'investigation' ? 'расследование' : 'обзор'}${
      spec.attachments.length > 0 ? `, вложений: ${spec.attachments.length}` : ''
    }${spec.clarifications.length > 0 ? `, уточнений: ${spec.clarifications.length}` : ''}`,
  );

  // Шаг 3–4: Цикл Главного агента и модулей-помощников вокруг общей Доски расследования.
  progress(
    10,
    spec.mode === 'investigation'
      ? 'Выдвигаю проверяемые версии и запускаю цикл расследования'
      : 'Планирую и собираю материалы по теме',
  );
  const state = await runInvestigationGraph({ spec, settings, ctx, deps, budget, progress, log });
  const plan = stateToPlan(state, settings);
  details.push(...state.details);
  notices.push(...state.notices);

  const hypInfo = plan.hypotheses && plan.hypotheses.length > 0 ? `, ${versionsWord(plan.hypotheses.length)}` : '';
  log(
    `Цикл расследования завершён к ${formatDuration(budget.elapsed())}: вызовов модулей ${state.toolHistory.length}, ${questionsWord(plan.questions.length)}${hypInfo}, прочитано страниц: ${state.pagesRead}`,
  );

  const sources = state.registry.all();
  const sentEntries = state.entries.filter((e) => e.status !== 'skipped');
  const failedEntries = sentEntries.filter((e) => e.status === 'error');
  if (deps.providers.length === 0) notices.push('Поиск не выполнялся: поисковый сервис не подключён.');
  else if (failedEntries.length > 0 && failedEntries.length * 2 >= sentEntries.length) {
    const reasons = [...new Set(failedEntries.map((e) => e.note).filter(Boolean))];
    const why = reasons.length > 0 ? ` (${reasons.slice(0, 2).join('; ')})` : '';
    notices.push(`Поисковые сервисы не ответили: ${failedEntries.length} из ${sentEntries.length} вопросов без ответа${why}.`);
  }
  if (state.skippedByTime > 0) {
    notices.push(`Из-за лимита времени отправлено ${sentEntries.length} из ${state.entries.length} вопросов; отчёт собран по найденному.`);
  }

  // Шаг 5–6: Сведение по версиям / разделам и выпуск отчёта.
  progress(80, plan.hypotheses?.length ? 'Сопоставляю найденное с версиями' : 'Пишу отчёт по найденному');
  const searchRan = sentEntries.length > 0;
  let written: WrittenReport;
  try {
    const result = await writeReport({
      llm: deps.llm,
      settings,
      plan,
      sources,
      facts: state.facts,
      evidence: state.evidence,
      spec,
      budget,
      searchRan,
      searchConnected: deps.providers.length > 0,
    });
    written = result.report;
    if (result.failure) details.push(`Сведение выполнено упрощённо, без языковой модели: ${result.failure}.`);
  } catch {
    details.push('Сведение выполнено упрощённо: сбой при обращении к модели.');
    written = fallbackReport({
      settings,
      plan,
      sources,
      facts: state.facts,
      evidence: state.evidence,
      spec,
      searchRan,
      searchConnected: deps.providers.length > 0,
    });
  }
  const hasCollectedData = state.facts.length > 0 || getNonSearchEvidence(state.evidence).length > 0;
  if (written.simplified && hasCollectedData) {
    notices.push('Сведение выполнено без языковой модели: факты сгруппированы по типам источников.');
  }
  log(`Сведение завершено к ${formatDuration(budget.elapsed())}`);
  if (state.extractionFallbacks > 0) {
    const why = state.extractionFailures.length > 0 ? ` (${state.extractionFailures.join('; ')})` : '';
    details.push(
      `Факты взяты из сниппетов результатов без обработки моделью: по ${state.extractionFallbacks} из ${state.entries.length} вопросов${why}.`,
    );
  }
  if (sources.length === 0 && sentEntries.length > 0 && !notices.some((n) => n.startsWith('Поисковые сервисы не ответили'))) {
    notices.push('Поиск не вернул доступных источников.');
  }
  if (sentEntries.length > 0) details.push(...languageGaps(plan, sources));
  // Пометки уходят в лог без текстов поисковых вопросов; значения секретов закрывает redactor.
  for (const detail of dedupe(details)) log(detail);

  progress(90, 'Собираю отчёт');
  const doc: ReportDoc = redactor.deep(
    assembleReport({
      title: written.title,
      body: written.body,
      notices: dedupe(notices).slice(0, 3),
      sources: appendixSources(sources, written.linked, written.basis),
    }),
  );

  progress(95, 'Сохраняю PDF и Markdown');
  const files = await writeFiles(ctx, doc, new Date(deps.now()));
  const reportStatus = !written.simplified ? 'complete' : hasCollectedData ? 'partial' : 'empty';
  const label = reportStatus === 'complete' ? 'Готово' : reportStatus === 'partial' ? 'Частичный отчёт' : 'Нет данных';
  log(
    `${label}. Вопросов: ${plan.questions.length} · отправлено: ${sentEntries.length} · сервисов: ${deps.providers.length} · источников: найдено ${sources.length}, прочитано ${state.pagesRead}, в отчёте ${doc.sources.length} · время: ${formatDuration(budget.elapsed())}`,
  );
  progress(100, label);

  const summary = [doc.lead, ...dedupe(notices).filter((n) => !doc.lead.includes(n))].filter(Boolean).join('\n');
  return redactor.deep({
    ...files,
    reportStatus,
    title: doc.title,
    summary,
    markdown: doc.markdown,
    assumptions: plan.assumptions.length > 0 ? plan.assumptions.join('\n') : 'Допущений нет: тема понята без уточнений.',
    languages: plan.languages.map(languageName).join(', '),
    sources: doc.sources.map((s, i) => ({ '№': i + 1, Источник: s.title, Ссылка: s.url })),
  });
}

function dedupe(items: string[]): string[] {
  return [...new Set(items.filter(Boolean))];
}

function languageGaps(plan: ResearchPlan, sources: Source[]): string[] {
  return plan.languages
    .filter((lang) => !sources.some((s) => s.language === lang))
    .map((lang) => `На языке «${languageName(lang)}» подходящих источников не найдено.`);
}

async function writeFiles(ctx: AgentContext, doc: ReportDoc, date: Date): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  out.reportMd = await ctx.files.write('report.md', doc.markdown);
  try {
    out.reportPdf = await ctx.files.write('report.pdf', await renderPdf(doc.markdown, { title: doc.title, date }, ctx.files.renderPdf));
  } catch (err) {
    ctx.log(`PDF не сформирован: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
  }
  return out;
}
