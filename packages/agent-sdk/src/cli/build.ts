import path from 'node:path';
import { bundleHandler } from './load.js';

/** Сборка для контейнера: dist/handler.js (бандл handler) и ui/dist (vite). */
export async function runBuild(agentDir: string): Promise<void> {
  await bundleHandler(agentDir, path.join(agentDir, 'dist', 'handler.js'));
  const { build } = await import('vite');
  await build({ configFile: path.join(agentDir, 'vite.config.ts'), root: path.join(agentDir, 'ui'), logLevel: 'warn' });
  console.log('Собрано: dist/handler.js, ui/dist');
}
