import { defineAgent, type AgentContext } from '@office/agent-sdk';

export async function handler(input: { text: string; file?: string }, ctx: AgentContext) {
  // Подсказка: для поиска по большим документам есть ctx.rag (addFile / addText / search), см. README, раздел «Правила».
  ctx.progress(10, 'Читаю вход');
  let result = `Получено: ${input.text}`;

  if (input.file) {
    const content = await ctx.files.readText(input.file);
    result += `\nФайл «${input.file}»: ${content.length} символов`;
  }

  ctx.progress(70, 'Сохраняю результат');
  const resultFile = await ctx.files.write('result.txt', result);
  return { result, resultFile };
}

export default defineAgent(handler);
