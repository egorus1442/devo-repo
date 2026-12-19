import type { AgentContext } from '@office/agent-sdk';
import { addOpen } from './analyze.js';
import { guardDocument, type GuardFinding } from './guard.js';
import { CHECKLIST, TZ_TEMPLATE, WORDING_RULES } from './knowledge/index.js';
import { asString, chatJson } from './llmJson.js';
import { limitWords } from './render/index.js';
import { SECTION_ORDER, SECTION_TITLES, type Fact, type InterviewState, type SectionId, type TzDocument, type TzSectionKey } from './types.js';

const DOC_KEYS: TzSectionKey[] = [...SECTION_ORDER, 'risks', 'summary'];

const SYSTEM = `Ты пишешь техническое задание на ИИ-агента для разработчика по фактам, собранным в интервью с заказчиком.
Верни JSON: {"title": "Техническое задание: …", ${DOC_KEYS.map((k) => `"${k}": "Markdown раздела"`).join(', ')}}.
Правила:
- Используй ТОЛЬКО перечисленные факты. Ничего не добавляй от себя: ни чисел, ни названий систем, ни примеров. Чего нет в фактах — того нет в ТЗ.
- Не пиши сроки разработки, стоимость, бюджет, технологии, архитектуру и обещания.
- Сценарии — по формату «Когда X → пользователь делает Y → агент делает Z → результат W», нумерованным списком.
- Метрики и критерии приёмки — только с числом или порогом из фактов, списком; без слов «быстро», «удобно», «качественно».
- Раздел risks — коротко о рисках, заметных из фактов; таблицу открытых вопросов добавит система.
- summary — не больше 300 слов, только факты из остальных разделов.
- Заголовки разделов не пиши, только содержание. Разделы без фактов оставь пустой строкой.`;

function sourceNote(f: Fact): string {
  return typeof f.source === 'object' ? ` (источник: ${f.source.file})` : '';
}

function factLine(f: Fact): string {
  return `- ${f.text}${sourceNote(f)}`;
}

/** Документ из фактов без модели: запасной путь и основа для проверки полноты. */
export function documentFromFacts(state: InterviewState): TzDocument {
  const doc = { title: titleFor(state) } as TzDocument;
  for (const id of SECTION_ORDER) {
    const facts = state.facts.filter((f) => f.section === id);
    doc[id] = facts.map((f) => `${id === 'scenarios' ? '1.' : '-'} ${f.text}${sourceNote(f)}`).join('\n');
  }
  doc.risks = state.contradictions
    .filter((c) => c.status === 'open')
    .map((c) => `- Противоречие: «${c.a}» / «${c.b}»`)
    .join('\n');
  const head = state.facts.filter((f) => f.section === 'problem' || f.section === 'scenarios').map((f) => f.text);
  doc.summary = [state.task, ...head].map((t) => (/[.!?…]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`)).join(' ');
  return doc;
}

function titleFor(state: InterviewState): string {
  const task = state.task.replace(/\s+/g, ' ').trim();
  const short = task.length > 90 ? `${task.slice(0, 89).trimEnd()}…` : task;
  return short ? `Техническое задание: ${short}` : 'Техническое задание на ИИ-агента';
}

const SECTION_FOR: Partial<Record<TzSectionKey | 'prompt', SectionId>> = Object.fromEntries(SECTION_ORDER.map((s) => [s, s]));

/** Найденное проверкой — в открытые вопросы, чтобы разработчик увидел пробел, а не выдумку. */
function findingsToQuestions(state: InterviewState, findings: GuardFinding[]): void {
  for (const f of findings) {
    const section = SECTION_FOR[f.section] ?? 'problem';
    if (f.kind === 'unsupported') {
      addOpen(state, { section, text: `Уточнить: ${f.text}`, blocker: false, reason: `Не подтверждено заказчиком: ${f.detail ?? ''}`.trim() });
    } else if (f.kind === 'metric_without_number') {
      addOpen(state, { section: 'metrics', text: `${METRIC_PREFIX}${f.text}`, blocker: false, reason: METRIC_REASON });
    }
  }
}

const METRIC_PREFIX = 'Задать число или порог: ';
const METRIC_REASON = 'Без числа метрику нельзя проверить';

/** Метрики без числа — в открытые вопросы до этапа уточнений, чтобы их спросили, а не нашли при сборке. */
export function metricGaps(state: InterviewState): void {
  for (const f of state.facts) {
    if (f.section !== 'metrics' || /\d/.test(f.text)) continue;
    addOpen(state, { section: 'metrics', itemKey: f.itemKey, text: `${METRIC_PREFIX}${f.text}`, blocker: false, reason: METRIC_REASON, factId: f.id });
  }
}

export interface Generated {
  doc: TzDocument;
  findings: GuardFinding[];
  /** Разделы, по которым нет ни одного факта. */
  emptySections: SectionId[];
  usedModel: boolean;
}

export async function generateDocument(ctx: AgentContext, state: InterviewState): Promise<Generated> {
  const facts = SECTION_ORDER.map((id) => {
    const list = state.facts.filter((f) => f.section === id);
    return `## ${SECTION_TITLES[id]} (${id})\n${list.length ? list.map(factLine).join('\n') : '(нет фактов)'}`;
  }).join('\n\n');
  const template = TZ_TEMPLATE.map((t) => `- ${t.key} — ${t.title}: ${t.description}`).join('\n');
  const wording = WORDING_RULES.slice(0, 6).map((r) => `- «${r.bad}» → «${r.good}»`).join('\n');
  const contradictions = state.contradictions.filter((c) => c.status === 'open');
  const user = [
    `Задача заказчика: ${state.task}`,
    `Шаблон разделов:\n${template}`,
    `Как формулировать:\n${wording}`,
    `Факты:\n${facts}`,
    contradictions.length ? `Неснятые противоречия (только в risks):\n${contradictions.map((c) => `- «${c.a}» / «${c.b}»`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  let raw = documentFromFacts(state);
  let usedModel = false;
  const result = await chatJson(
    ctx.llm,
    [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: user },
    ],
    { model: 'smart', temperature: 0.2, maxTokens: 8000, signal: ctx.signal, retries: 2 },
  );
  if (result.ok) {
    const fromModel = { title: asString(result.value.title, 200) || raw.title } as TzDocument;
    for (const key of DOC_KEYS) {
      const v = result.value[key];
      fromModel[key] = typeof v === 'string' ? v.trim().slice(0, 20_000) : raw[key];
    }
    raw = fromModel;
    usedModel = true;
  } else {
    ctx.log(`ТЗ собрано из фактов без модели: ${result.reason}`);
  }

  const { doc, findings } = guardDocument(raw, state);
  doc.summary = limitWords(doc.summary, 350).text;
  findingsToQuestions(state, findings);
  for (const f of findings) ctx.log(`Проверка ТЗ: убрано из «${f.section}» (${f.kind}): ${f.text.slice(0, 160)}`);

  const emptySections = SECTION_ORDER.filter((id) => !state.facts.some((f) => f.section === id));
  return { doc, findings, emptySections, usedModel };
}

/** Отчёт о полноте (ТЗ 4.5): какие обязательные пункты не закрыты фактами. */
export function completenessReport(state: InterviewState): string {
  const required = CHECKLIST.filter((i) => i.required);
  const closed = required.filter((i) => state.facts.some((f) => f.itemKey === i.key));
  const gaps = SECTION_ORDER.filter((s) => required.some((i) => i.section === s && !closed.includes(i))).map((s) => SECTION_TITLES[s]);
  const blockers = state.openQuestions.filter((q) => q.blocker).length;
  const parts = [`Закрыто пунктов чек-листа: ${closed.length} из ${required.length}.`];
  if (gaps.length) parts.push(`Есть пробелы в разделах: ${gaps.join(', ')}.`);
  parts.push(`Открытых вопросов: ${state.openQuestions.length}${blockers ? `, из них блокеров: ${blockers}` : ''}.`);
  return parts.join(' ');
}
