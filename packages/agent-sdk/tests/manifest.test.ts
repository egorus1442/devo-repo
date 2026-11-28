import { describe, expect, it } from 'vitest';
import { validateManifest } from '../src/manifest.js';
import { baseManifest } from './helpers.js';

describe('validateManifest', () => {
  it('принимает корректный манифест', () => {
    expect(validateManifest(baseManifest)).toEqual([]);
  });

  it('ругается на плохой slug, лишние поля и отсутствие input', () => {
    const errors = validateManifest({ ...baseManifest, slug: 'Bad_Slug', extra: 1, input: undefined });
    expect(errors.join('\n')).toMatch(/slug/);
    expect(errors.join('\n')).toMatch(/extra|additional/);
    expect(errors.join('\n')).toMatch(/input/);
  });

  it('required должен ссылаться на описанные поля', () => {
    const errors = validateManifest({ ...baseManifest, input: { type: 'object', properties: {}, required: ['x'] } });
    expect(errors[0]).toContain('«x»');
  });

  it('проверяет формат секретов и лимиты', () => {
    expect(validateManifest({ ...baseManifest, secrets: [{ key: 'lower', description: '' }] }).length).toBeGreaterThan(0);
    expect(validateManifest({ ...baseManifest, limits: { runTimeoutSec: 0 } }).length).toBeGreaterThan(0);
  });
});
