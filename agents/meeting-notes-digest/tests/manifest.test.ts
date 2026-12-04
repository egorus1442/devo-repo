import { validateManifest } from '@office/agent-sdk';
import { describe, expect, it } from 'vitest';
import manifest from '../agent.json';

const props = manifest.input.properties as Record<string, { type: string; format?: string; title?: string }>;

describe('манифест агента', () => {
  it('проходит схему SDK', () => {
    expect(validateManifest(manifest)).toEqual([]);
  });

  it('ничего не обязательно: вход может быть только аудио (текст больше не required)', () => {
    expect(manifest.input.required).toEqual([]);
  });

  it('текст — textarea, необязательный', () => {
    expect(props.text).toMatchObject({ type: 'string', format: 'textarea' });
  });

  it('аудио — отдельные файловые поля audio1…audio10 (SDK держит один файл на имя поля)', () => {
    const audio = Object.keys(props).filter((k) => /^audio\d+$/.test(k));
    expect(audio).toEqual(Array.from({ length: 10 }, (_, i) => `audio${i + 1}`));
    for (const key of audio) expect(props[key]).toMatchObject({ type: 'string', format: 'file' });
    expect(props.audio1?.title).toMatch(/m4a, mp3, wav, ogg/);
  });

  it('выход: результат, замечания, расшифровка — без файла результата', () => {
    expect(Object.keys(manifest.output.properties)).toEqual(['result', 'notice', 'transcript']);
    for (const field of Object.values(manifest.output.properties) as Array<{ type: string; format?: string }>) expect(field.format).toBeUndefined();
  });

  it('лимиты рассчитаны на локальное распознавание и записи до 10 минут', () => {
    expect(manifest.limits).toEqual({ cpu: 2, memoryMb: 2048, runTimeoutSec: 600 });
    expect(manifest.secrets).toEqual([]);
  });
});
