import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Читает `.env.local` агента в process.env; уже заданные переменные не перезаписывает. */
export function loadEnvLocal(agentDir: string): void {
  const file = path.join(agentDir, '.env.local');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let value = m[2]!;
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[m[1]!] === undefined) process.env[m[1]!] = value;
  }
}
