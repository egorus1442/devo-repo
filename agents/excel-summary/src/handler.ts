import { defineAgent, type AgentContext } from '@office/agent-sdk';
import { buildReportMarkdown, summarize } from './summary';

export async function handler(input: { file: string }, ctx: AgentContext) {
  ctx.progress(10, 'Читаю файл');
  const rows = await ctx.files.readTable(input.file);
  ctx.log(`Строк в файле: ${rows.length}`);

  ctx.progress(40, 'Считаю суммы по отделам');
  const result = summarize(rows);
  ctx.log(`Колонки: отдел = «${result.columns.department}», сумма = «${result.columns.amount}»`);
  if (result.skipped > 0) ctx.log(`Пропущено строк с непонятной суммой: ${result.skipped}`);

  // Вывод — приятное дополнение: без LLM отчёт всё равно собирается.
  let insight: string | null = null;
  if (ctx.llm.available) {
    ctx.progress(60, 'Формулирую вывод');
    try {
      insight = await ctx.llm.chat(
        [
          { role: 'system', content: 'Ты финансовый аналитик. Пиши по-русски, 2–3 предложения, без списков.' },
          {
            role: 'user',
            content: `Сводка по отделам (сумма, количество строк):\n${JSON.stringify(result.summary)}\nСделай короткий вывод: кто лидирует и что бросается в глаза.`,
          },
        ],
        { temperature: 0.2, maxTokens: 300, signal: ctx.signal },
      );
    } catch (err) {
      ctx.log(`Вывод пропущен: ${(err as Error).message}`);
    }
  } else {
    ctx.log('LLM недоступен — отчёт без вывода');
  }

  ctx.progress(85, 'Собираю отчёт');
  const report = await ctx.files.writeDocx('report.docx', buildReportMarkdown(input.file, result, insight));
  return { report, summary: result.summary, skipped: result.skipped, ...(insight ? { insight: insight.trim() } : {}) };
}

export default defineAgent(handler);
