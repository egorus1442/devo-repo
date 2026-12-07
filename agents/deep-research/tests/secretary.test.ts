import { describe, expect, it } from 'vitest';
import { createBudget } from '../src/budget';
import { normalizeInput } from '../src/input';
import { readInputAttachments, runSecretary } from '../src/secretary';
import { DRONES_TOPIC, fakeLlm, INVESTIGATION_TOPIC, type LlmCallKind, testContext } from './helpers';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('Секретарь (src/secretary.ts)', () => {
  it('для простого обзорного запроса не ставит паузу и сразу формирует TaskSpec в режиме overview', async () => {
    const ctx = testContext();
    const budget = createBudget(Date.now, ctx.signal);
    const spec = await runSecretary({
      settings: normalizeInput({ topic: DRONES_TOPIC }),
      ctx,
      llm: fakeLlm(),
      budget,
    });

    expect(spec.mode).toBe('overview');
    expect(ctx.askedQuestions).toHaveLength(0);
    expect(spec.objective).toContain('оборон');
  });

  it('для задачи-расследования с пробелами задаёт 2–5 вопросов через ctx.askQuestions и упаковывает ответы в TaskSpec', async () => {
    const calls: Array<{ kind: LlmCallKind; text: string; contentParts?: unknown[] }> = [];
    const ctx = testContext(
      {},
      {
        inputFiles: {
          'board.png': TINY_PNG,
          'notes.txt': 'Найден металлический кожух 45x30 мм, следы герметика.',
          'pins.csv': 'pin,signal\n1,VCC\n2,GND\n3,TXD',
        },
        replies: [
          {
            answers: {
              voltage: '24–28 В',
              markings: 'Разъём СНЦ23-12',
            },
            comment: 'Обнаружен в лесополосе 14 ноября',
          },
        ],
      },
    );

    let clock = 10_000;
    const budget = createBudget(() => clock, ctx.signal);
    const llm = fakeLlm({ calls: calls as never });

    const spec = await runSecretary({
      settings: normalizeInput({
        topic: INVESTIGATION_TOPIC,
        attachments: ['board.png', 'notes.txt', 'pins.csv'],
      }),
      ctx,
      llm,
      budget,
    });

    // Проверена пауза и структура вопросов
    expect(ctx.askedQuestions).toHaveLength(1);
    const asked = ctx.askedQuestions[0]!.questions;
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(asked.length).toBeLessThanOrEqual(5);
    expect(asked.every((q) => !q.required)).toBe(true);

    // Изображение ушло в мультимодальный вызов как image_url data:image/png;base64,...
    const secCall = calls.find((c) => c.kind === 'secretary');
    expect(secCall?.contentParts).toBeDefined();
    const parts = secCall!.contentParts as Array<{ type: string; image_url?: { url: string }; text?: string }>;
    expect(parts.some((p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,'))).toBe(true);
    expect(parts.some((p) => p.type === 'text' && p.text?.includes('VCC') && p.text?.includes('герметика'))).toBe(true);

    // Итоговый TaskSpec содержит вводные из файлов, снимка и ответы человека
    expect(spec.mode).toBe('investigation');
    expect(spec.skippedClarification).toBe(false);
    expect(spec.attachments.map((a) => a.kind)).toEqual(['image', 'document', 'table']);
    expect(spec.clarifications.some((c) => c.answer === '24–28 В')).toBe(true);
    expect(spec.clarifications.some((c) => c.answer.includes('СНЦ23-12'))).toBe(true);
    expect(spec.knownFacts.join('\n')).toContain('14 ноября');
  });

  it('поддерживает кнопку «Продолжить с тем, что есть» (skipped: true) и фиксирует допущения', async () => {
    const ctx = testContext({}, { replies: [{ answers: {}, skipped: true }] });
    const budget = createBudget(Date.now, ctx.signal);
    const spec = await runSecretary({
      settings: normalizeInput({ topic: INVESTIGATION_TOPIC }),
      ctx,
      llm: fakeLlm(),
      budget,
    });

    expect(ctx.askedQuestions).toHaveLength(1);
    expect(spec.mode).toBe('investigation');
    expect(spec.skippedClarification).toBe(true);
    expect(spec.clarifications).toHaveLength(0);
    expect(spec.assumptions.length).toBeGreaterThan(0);
  });

  it('без доступной LLM не падает, не ставит паузу и читает текстовые вложения', async () => {
    const ctx = testContext({}, { inputFiles: { 'doc.txt': 'Входные параметры узла: частота 868 МГц' } });
    const budget = createBudget(Date.now, ctx.signal);
    const spec = await runSecretary({
      settings: normalizeInput({ topic: INVESTIGATION_TOPIC, attachments: ['doc.txt', 'missing.pdf'] }),
      ctx,
      llm: fakeLlm({ available: false }),
      budget,
    });

    expect(ctx.askedQuestions).toHaveLength(0);
    expect(spec.knownFacts.join('\n')).toContain('868 МГц');
    expect(spec.notes.some((n) => n.includes('missing.pdf'))).toBe(true);
  });

  it('readInputAttachments разбирает таблицы, текст и пропускает битые ссылки без падения', async () => {
    const ctx = testContext({}, { inputFiles: { 'table.csv': 'col1,col2\nA,10\nB,20', 'pic.jpg': TINY_PNG } });
    const { parsed, notes } = await readInputAttachments(['table.csv', 'pic.jpg', 'absent.docx'], ctx.files);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.kind).toBe('table');
    expect(parsed[0]!.text).toContain('col1 | col2');
    expect(parsed[1]!.kind).toBe('image');
    expect(parsed[1]!.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(notes).toHaveLength(1);
  });
});
