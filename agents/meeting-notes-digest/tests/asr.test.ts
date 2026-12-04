import { describe, expect, it } from 'vitest';
import { ASR_BUDGET_SEC, createTranscriber, formatClock, isUnclear, modelInstalled, projectedTotalSec } from '../src/asr';
import { DigestError } from '../src/types';

const signal = new AbortController().signal;

describe('formatClock', () => {
  it('минуты и секунды с ведущими нулями', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(192.7)).toBe('03:12');
    expect(formatClock(-5)).toBe('00:00');
  });
});

describe('isUnclear', () => {
  it('пустой текст на сегменте от 1,5 с — неразборчиво, на коротком — нет', () => {
    expect(isUnclear('', 2)).toBe(true);
    expect(isUnclear('', 1)).toBe(false);
  });

  it('слишком мало текста на длинный сегмент — неразборчиво', () => {
    expect(isUnclear('да', 10)).toBe(true);
    expect(isUnclear('Надо позвонить поставщику сегодня', 4)).toBe(false);
    expect(isUnclear('да', 2)).toBe(false);
  });
});

describe('projectedTotalSec (сторож времени)', () => {
  it('пока наблюдали меньше 20 секунд или ничего не обработано, прогноза нет', () => {
    expect(projectedTotalSec(10, 50, 600)).toBeNull();
    expect(projectedTotalSec(30, 0, 600)).toBeNull();
  });

  it('прогноз пропорционален измеренной скорости', () => {
    expect(projectedTotalSec(30, 60, 600)).toBe(300);
    expect(projectedTotalSec(60, 60, 600)).toBe(600);
  });

  it('10 минут при скорости 0,126 укладываются в бюджет, при скорости 1 — нет', () => {
    expect(projectedTotalSec(40, 317, 600)!).toBeLessThan(ASR_BUDGET_SEC);
    expect(projectedTotalSec(40, 40, 600)!).toBeGreaterThan(ASR_BUDGET_SEC);
  });
});

describe('распознавание без модели', () => {
  it.skipIf(modelInstalled())('честно сообщает, что модель не установлена, а не отдаёт пустой текст', async () => {
    const audio = { samples: new Float32Array(16000), durationSec: 1 };
    const promise = createTranscriber().transcribe(audio, { signal });
    await expect(promise).rejects.toBeInstanceOf(DigestError);
    await expect(promise).rejects.toThrow('модель не установлена');
  });
});

// Реальная модель (npm run fetch-model): только детерминированные случаи без речи.
describe.skipIf(!modelInstalled())('распознавание на реальной модели', () => {
  it('тишина — «нет речи», без текста', async () => {
    const out = await createTranscriber().transcribe({ samples: new Float32Array(16000 * 5), durationSec: 5 }, { signal });
    expect(out).toEqual({ text: '', durationSec: 5, unclearCount: 0, noSpeech: true });
  });

  it('пустая запись — «нет речи»', async () => {
    const out = await createTranscriber().transcribe({ samples: new Float32Array(0), durationSec: 0 }, { signal });
    expect(out.noSpeech).toBe(true);
  });

  it('отмена прогона прерывает распознавание', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(createTranscriber().transcribe({ samples: new Float32Array(16000 * 5), durationSec: 5 }, { signal: controller.signal })).rejects.toThrow();
  });
});
