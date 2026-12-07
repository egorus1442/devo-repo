import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Ajv } from 'ajv';
import { validateAllowedHostPattern } from './tools.js';
import type { AgentManifest } from './types.js';

const schema = JSON.parse(
  readFileSync(new URL('../schema/agent.schema.json', import.meta.url), 'utf8'),
) as object;

const ajv = new Ajv({ allErrors: true, strict: false });
const validator = ajv.compile(schema);

/** Возвращает список человекочитаемых ошибок; пустой — манифест корректен. */
export function validateManifest(manifest: unknown): string[] {
  if (validator(manifest)) {
    const m = manifest as AgentManifest;
    const errors: string[] = [];
    const inputKeys = Object.keys(m.input.properties);
    for (const key of m.input.required ?? []) {
      if (!inputKeys.includes(key)) errors.push(`input.required: поле «${key}» не описано в properties`);
    }
    for (const host of m.allowedHosts ?? []) {
      const err = validateAllowedHostPattern(host);
      if (err) errors.push(`allowedHosts: ${err}`);
    }
    for (const host of m.tools?.allowedHosts ?? []) {
      const err = validateAllowedHostPattern(host);
      if (err) errors.push(`tools.allowedHosts: ${err}`);
    }
    return errors;
  }
  return (validator.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'ошибка'}`);
}

export function loadManifest(manifestPath = path.resolve('agent.json')): AgentManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`Не удалось прочитать манифест ${manifestPath}: ${(err as Error).message}`);
  }
  const errors = validateManifest(parsed);
  if (errors.length > 0) throw new Error(`Манифест ${manifestPath} не прошёл проверку:\n- ${errors.join('\n- ')}`);
  return parsed as AgentManifest;
}
