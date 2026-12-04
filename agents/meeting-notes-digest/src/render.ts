import type { Digest, Task } from './types';

export const EMPTY_BLOCK = 'не упоминалось';

export const HEADINGS = {
  summary: 'Резюме',
  tasks: 'Задачи',
  ideas: 'Идеи и вопросы на анализ',
  risks: 'Риски и открытые вопросы',
} as const;

function taskLine(task: Task): string {
  const parts = [task.what.replace(/[.;]+$/, '')];
  if (task.who) parts.push(`Кто: ${task.who}`);
  if (task.due) parts.push(`Срок: ${task.due}`);
  return `— ${parts.join('. ')}`;
}

function bullets(items: string[]): string {
  return items.length > 0 ? items.map((item) => `— ${item.replace(/[.;]+$/, '')}`).join('\n') : EMPTY_BLOCK;
}

/** Нет ни одного блока с содержанием. */
export function isDigestEmpty(digest: Digest): boolean {
  return (
    digest.empty ||
    [digest.summary, digest.tasks, digest.ideas, digest.risks, digest.unclear, digest.questions].every((block) => block.length === 0)
  );
}

/**
 * Текст результата: ровно четыре блока в фиксированном порядке. Неясные места и вопросы для уточнения
 * стоят в конце четвёртого блока, чтобы блоков оставалось четыре; пустой блок помечается «не упоминалось».
 */
export function renderDigest(digest: Digest): string {
  const open = [...digest.risks, ...digest.unclear.map((item) => `Неясно: ${item}`), ...digest.questions.map((item) => `Уточнить: ${item}`)];
  return [
    `${HEADINGS.summary}\n${digest.summary.length > 0 ? digest.summary.join(' ') : EMPTY_BLOCK}`,
    `${HEADINGS.tasks}\n${digest.tasks.length > 0 ? digest.tasks.map(taskLine).join('\n') : EMPTY_BLOCK}`,
    `${HEADINGS.ideas}\n${bullets(digest.ideas)}`,
    `${HEADINGS.risks}\n${bullets(open)}`,
  ].join('\n\n');
}
