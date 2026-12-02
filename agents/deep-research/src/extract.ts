import type { AgentLlm } from '@office/agent-sdk';
import { EXTRACT_CALL_LIMIT_MS, type Budget } from './budget';
import { asIntArray, asString, chatJson } from './llmJson';
import type { Fact, PlanQuestion, Source } from './types';

const MAX_FACTS_PER_QUESTION = 6;

function buildPrompt(question: PlanQuestion, sources: Source[]): { system: string; user: string } {
  const system = [
    'Ты извлекаешь факты из результатов поиска для исследовательского отчёта на русском языке.',
    `Из сниппетов ниже извлеки до ${MAX_FACTS_PER_QUESTION} фактов, относящихся к вопросу.`,
    'Правила:',
    '- Только то, что прямо сказано в сниппетах. Ничего не додумывай и не используй свои знания.',
    '- Сохраняй числа, даты, названия систем, организаций и стран точно.',
    '- Каждый факт — одно самостоятельное предложение по-русски (иноязычные названия оставляй как есть).',
    '- У факта укажи номера источников, на которые он опирается (числа из [S…]).',
    '- Если по вопросу в сниппетах ничего полезного нет — верни пустой список.',
    'Ответ — только JSON: {"facts":[{"text":"…","sources":[1]}]}',
  ].join('\n');
  const body = sources.map((s) => `[S${s.id}] ${s.title} (${s.domain})\n${s.snippet.slice(0, 600)}`).join('\n\n');
  return { system, user: `Вопрос: ${question.text}\n\nРезультаты поиска:\n${body}` };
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
    .slice(0, MAX_FACTS_PER_QUESTION);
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
    { model: 'fast', temperature: 0, maxTokens: 2000, retries: 1, signal: budget.signalFor(EXTRACT_CALL_LIMIT_MS) },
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
  return { facts: facts.slice(0, MAX_FACTS_PER_QUESTION), usedModel: true };
}
