import { describe, expect, it } from 'vitest';
import { buildMultimodalUserContent, formatAttachmentsForPrompt } from '../src/attachments';
import { createBudget } from '../src/budget';
import { normalizeInput } from '../src/input';
import { buildOrchestratedPlan } from '../src/orchestrator';
import { readInputAttachments, runSecretary } from '../src/secretary';
import { writeReport } from '../src/synthesis';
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

    // Итоговый TaskSpec содержит вводные из файлов, снимка и ответы человека + полные данные вложений
    expect(spec.mode).toBe('investigation');
    expect(spec.skippedClarification).toBe(false);
    expect(spec.attachments.map((a) => a.kind)).toEqual(['image', 'document', 'table']);
    expect(spec.attachments[0]!.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(spec.attachments[1]!.text).toContain('Найден металлический кожух 45x30 мм, следы герметика.');
    expect(spec.attachments[2]!.tableMeta).toEqual({ columns: ['pin', 'signal'], totalRows: 3, sampleRows: 3 });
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

  it('readInputAttachments разбирает таблицы (до 60 строк + tableMeta), длинный текст (до 24 000 симв.) и пропускает битые ссылки', async () => {
    const longDoc = `${'Параметр блока телеметрии. '.repeat(250)}ФИНАЛЬНЫЙ_МАРКЕР_7000`;
    const bigCsv = ['idx,rail,val', ...Array.from({ length: 75 }, (_, i) => `${i + 1},V${i + 1},${(i + 1) * 10}`)].join('\n');
    const ctx = testContext({}, { inputFiles: { 'table.csv': bigCsv, 'long.txt': longDoc, 'pic.jpg': TINY_PNG } });
    const { parsed, notes } = await readInputAttachments(['table.csv', 'long.txt', 'pic.jpg', 'absent.docx'], ctx.files);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]!.kind).toBe('table');
    expect(parsed[0]!.text).toContain('idx | rail | val');
    expect(parsed[0]!.text).toContain('60 | V60 | 600');
    expect(parsed[0]!.tableMeta).toEqual({ columns: ['idx', 'rail', 'val'], totalRows: 75, sampleRows: 60 });
    expect(parsed[1]!.kind).toBe('document');
    expect(parsed[1]!.text!.length).toBeGreaterThan(6_000);
    expect(parsed[1]!.text).toContain('ФИНАЛЬНЫЙ_МАРКЕР_7000');
    expect(parsed[2]!.kind).toBe('image');
    expect(parsed[2]!.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(notes).toHaveLength(1);
  });

  it('сохраняет dataUrl, полный текст и tableMeta из reply.files и напрямую передаёт их в Главного агента и синтез отчёта', async () => {
    const calls: Array<{ kind: LlmCallKind; text: string; contentParts?: unknown[] }> = [];
    const longSpecDoc = `${'Спецификация тракта питания и кварцевого термостата. '.repeat(120)}СЕКРЕТНЫЙ_КОД_ПЛАТЫ_X99`;
    const ctx = testContext(
      {},
      {
        inputFiles: {
          'spec.txt': longSpecDoc,
          'extra_photo.png': TINY_PNG,
          'measurements.csv': 'ch,freq_mhz,dbm\n1,868.1,-42\n2,868.5,-39',
        },
        replies: [
          {
            answers: { voltage: '27 В' },
            files: ['extra_photo.png', 'measurements.csv'],
          },
        ],
      },
    );

    const budget = createBudget(Date.now, ctx.signal);
    const llm = fakeLlm({ calls: calls as never });
    const settings = normalizeInput({
      topic: INVESTIGATION_TOPIC,
      attachments: ['spec.txt'],
    });

    const spec = await runSecretary({ settings, ctx, llm, budget });
    expect(spec.attachments.map((a) => a.name)).toEqual(['spec.txt', 'extra_photo.png', 'measurements.csv']);
    expect(spec.attachments[0]!.text).toContain('СЕКРЕТНЫЙ_КОД_ПЛАТЫ_X99');
    expect(spec.attachments[1]!.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(spec.attachments[2]!.tableMeta).toEqual({
      columns: ['ch', 'freq_mhz', 'dbm'],
      totalRows: 2,
      sampleRows: 2,
    });

    // Без снимков buildMultimodalUserContent возвращает обычную строку
    expect(typeof buildMultimodalUserContent('промпт', [spec.attachments[0]!])).toBe('string');
    const promptBlock = formatAttachmentsForPrompt(spec.attachments);
    expect(promptBlock).toContain('СЕКРЕТНЫЙ_КОД_ПЛАТЫ_X99');
    expect(promptBlock).toContain('ctx.files.readTable("measurements.csv")');
    expect(promptBlock).toContain('ch, freq_mhz, dbm');

    // Главный агент (orchestrator) получает и image_url снимка, и полный текст документа (>4000 симв.), и схему таблицы
    const plan = await buildOrchestratedPlan({ llm, spec, settings, budget });
    const orcCall = calls.find((c) => c.kind === 'orchestrator');
    expect(orcCall?.contentParts).toBeDefined();
    expect(orcCall!.text).toContain('СЕКРЕТНЫЙ_КОД_ПЛАТЫ_X99');
    expect(orcCall!.text).toContain('measurements.csv');
    expect(
      (orcCall!.contentParts as Array<{ type: string; image_url?: { url: string } }>).some(
        (p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,'),
      ),
    ).toBe(true);

    // Финальное сведение (synthesis) также видит реальный снимок (image_url), полный текст документа и таблицу
    await writeReport({
      llm,
      settings,
      plan,
      sources: [
        {
          id: 1,
          url: 'https://example.org/item',
          title: 'Отчёт по модулям телеметрии',
          snippet: 'Данные',
          domain: 'example.org',
          group: 'web',
          language: 'ru',
          foundBy: [0],
        },
      ],
      facts: [{ text: 'Серийный блок использует 12-контактный герметичный разъём.', sources: [1], question: 0 }],
      spec,
      budget,
      searchRan: true,
    });
    const synthCall = calls.find((c) => c.kind === 'synth');
    expect(synthCall?.contentParts).toBeDefined();
    expect(synthCall!.text).toContain('СЕКРЕТНЫЙ_КОД_ПЛАТЫ_X99');
    expect(synthCall!.text).toContain('ctx.files.readTable("measurements.csv")');
    expect(
      (synthCall!.contentParts as Array<{ type: string; image_url?: { url: string } }>).some(
        (p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,'),
      ),
    ).toBe(true);
  });
});
