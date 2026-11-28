import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentDefinition } from '../types.js';

/** Собирает src/handler.ts в .office-cache/handler.mjs (зависимости остаются внешними). */
export async function bundleHandler(agentDir: string, outfile?: string): Promise<string> {
  const { build } = await import('esbuild');
  const target = outfile ?? path.join(agentDir, '.office-cache', 'handler.mjs');
  mkdirSync(path.dirname(target), { recursive: true });
  await build({
    entryPoints: [path.join(agentDir, 'src', 'handler.ts')],
    outfile: target,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    sourcemap: 'inline',
    logLevel: 'silent',
  });
  return target;
}

export async function loadDefinition(agentDir: string): Promise<AgentDefinition> {
  const file = await bundleHandler(agentDir);
  process.env.OFFICE_AGENT_NO_AUTOSTART = '1';
  const mod = (await import(`${pathToFileURL(file).href}?t=${Date.now()}`)) as { default?: AgentDefinition };
  if (!mod.default || typeof mod.default.start !== 'function') {
    throw new Error('src/handler.ts должен экспортировать по умолчанию результат defineAgent(...)');
  }
  return mod.default;
}
