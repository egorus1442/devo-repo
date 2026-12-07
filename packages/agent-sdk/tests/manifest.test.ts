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

  it('проверяет формат секретов и лимиты (включая потолок 900–1200 с)', () => {
    expect(validateManifest({ ...baseManifest, secrets: [{ key: 'lower', description: '' }] }).length).toBeGreaterThan(0);
    expect(validateManifest({ ...baseManifest, limits: { runTimeoutSec: 0 } }).length).toBeGreaterThan(0);
    expect(validateManifest({ ...baseManifest, limits: { runTimeoutSec: 900 } })).toEqual([]);
    expect(validateManifest({ ...baseManifest, limits: { runTimeoutSec: 1200 } })).toEqual([]);
  });

  it('принимает белый список хостов allowedHosts и tools.allowedHosts и отклоняет опасные шаблоны', () => {
    expect(
      validateManifest({
        ...baseManifest,
        allowedHosts: ['api.open-meteo.com', '*.open-meteo.com', 'dem-store-server-core:8080', '127.0.0.1:18080'],
        tools: { allowedHosts: ['search-geo.internal'], fetchTimeoutMs: 15_000 },
      }),
    ).toEqual([]);

    expect(validateManifest({ ...baseManifest, allowedHosts: ['*'] }).join('\n')).toContain('allowedHosts');
    expect(validateManifest({ ...baseManifest, allowedHosts: ['*.com'] }).join('\n')).toContain('allowedHosts');
    expect(
      validateManifest({ ...baseManifest, tools: { allowedHosts: ['https://api.open-meteo.com/v1'] } }).join('\n'),
    ).toContain('tools.allowedHosts');
  });
});
