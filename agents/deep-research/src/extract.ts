import type { AgentLlm } from '@office/agent-sdk';
import { EXTRACT_CALL_LIMIT_MS, type Budget } from './budget';
import { asIntArray, asString, chatJson } from './llmJson';
import type { Fact, PlanQuestion, Source } from './types';

const MAX_FACTS_SNIPPETS = 6;
/** Из прочитанных страниц фактов больше: в них есть цифры, даты и детали, которых нет в сниппетах. */
const MAX_FACTS_PAGES = 10;
const SNIPPET_CHARS = 600;
const PAGE_CHARS = 2_600;

function maxFacts(sources: Source[]): number {
  return sources.some((s) => s.content) ? MAX_FACTS_PAGES : MAX_FACTS_SNIPPETS;
}

function sourceBlock(s: Source): string {
  const head = `[S${s.id}] ${s.title} (${s.domain})${s.date ? `, ${s.date.slice(0, 10)}` : ''}`;
  return s.content ? `${head}\nТекст страницы (фрагменты):\n${s.content.slice(0, PAGE_CHARS)}` : `${head}\n${s.snippet.slice(0, SNIPPET_CHARS)}`;
}

function buildPrompt(question: PlanQuestion, sources: Source[]): { system: string; user: string } {
  const limit = maxFacts(sources);
  const system = [
    'Ты извлекаешь факты из найденных материалов для исследовательского отчёта на русском языке.',
    `Из материалов ниже (фрагменты страниц или сниппеты) извлеки до ${limit} самых содержательных фактов, относящихся к вопросу.`,
    'Правила:',
    '- Только то, что прямо сказано в материалах. Ничего не додумывай и не используй свои знания.',
    '- Предпочитай конкретику: числа, даты, сроки, объёмы, названия продуктов, организаций и стран, результаты испытаний. Сохраняй их точно.',
    '- Если источник ссылается на чужое заявление (компания обещает, СМИ сообщают), так и пиши: «по заявлению X…».',
    '- Каждый факт — одно-два самостоятельных предложения по-русски (иноязычные названия оставляй как есть).',
    '- У факта укажи номера источников, на которые он опирается (числа из [S…]).',
    '- Если по вопросу в материалах ничего полезного нет — верни пустой список.',
    'Ответ — только JSON: {"facts":[{"text":"…","sources":[1]}]}',
  ].join('\n');
  return { system, user: `Вопрос: ${question.text}\n\nМатериалы:\n${sources.map(sourceBlock).join('\n\n')}` };
}

/** Чистит сниппет поиска: markdown-разметка, служебные «Title:», обрывки в начале, разумная длина. */
export function cleanSnippet(raw: string, max = 300): string {
  const text = raw
    .replace(/^\s*Title:[^\n]*\n?/gim, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>|]+/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.…,;:–-]+/, '')
    .trim();
  return shorten(text, max);
}

/** Обрезает текст по границе предложения или слова. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
}

/** Запасной вариант без модели: фрагмент сниппета с названием источника, привязанный к своему источнику. */
export function snippetFacts(questionIndex: number, sources: Source[]): Fact[] {
  return sources
    .map((s) => {
      const snippet = cleanSnippet(s.snippet);
      const title = s.title.replace(/^\[[A-Z]+\]\s*/, '').slice(0, 90);
      return { text: snippet ? `${title}: ${snippet}` : title, sources: [s.id], question: questionIndex };
    })
    .slice(0, MAX_FACTS_SNIPPETS);
}

/** Факты поровну по вопросам плана, чтобы обрезка не выбросила целые темы. */
export function spreadFacts(facts: readonly Fact[], max: number): Fact[] {
  const byQuestion = new Map<number, Fact[]>();
  for (const f of facts) byQuestion.set(f.question, [...(byQuestion.get(f.question) ?? []), f]);
  const queues = [...byQuestion.values()];
  const out: Fact[] = [];
  for (let i = 0; out.length < max && queues.some((q) => q.length > i); i += 1) {
    for (const queue of queues) {
      if (out.length >= max) break;
      if (queue[i]) out.push(queue[i]!);
    }
  }
  return out;
}

/** Извлекает факты из результатов одного вопроса (fast); при сбое модели — сниппеты как есть. */
export async function extractFacts(
  llm: AgentLlm,
  question: PlanQuestion,
  questionIndex: number,
  sources: Source[],
  budget: Budget,
): Promise<{ facts: Fact[]; usedModel: boolean; failure?: string }> {
  if (sources.length === 0) return { facts: [], usedModel: false };
  const { system, user } = buildPrompt(question, sources);
  const result = await chatJson(
    llm,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { model: 'fast', temperature: 0, maxTokens: 3000, retries: 1, signal: budget.signalFor(EXTRACT_CALL_LIMIT_MS) },
  );
  if (!result.ok) return { facts: snippetFacts(questionIndex, sources), usedModel: false, failure: result.reason };

  const valid = new Set(sources.map((s) => s.id));
  const facts: Fact[] = [];
  for (const item of Array.isArray(result.value.facts) ? result.value.facts : []) {
    const obj = item as { text?: unknown; sources?: unknown } | null;
    const text = asString(obj?.text, 500);
    const ids = asIntArray(obj?.sources).filter((id) => valid.has(id));
    if (text && ids.length > 0) facts.push({ text, sources: ids, question: questionIndex });
  }
  return { facts: facts.slice(0, maxFacts(sources)), usedModel: true };
}
