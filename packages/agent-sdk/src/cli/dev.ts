import path from 'node:path';
import { loadDefinition } from './load.js';

export async function runDev(agentDir: string): Promise<void> {
  const definition = await loadDefinition(agentDir);
  const port = Number(process.env.PORT ?? 8080);
  const agent = await definition.start({
    port,
    host: '127.0.0.1',
    dataDir: process.env.DATA_DIR ?? path.join(agentDir, '.data'),
    manifestPath: path.join(agentDir, 'agent.json'),
    uiDir: path.join(agentDir, 'ui', 'dist'),
  });
  console.log(`Агент: ${agent.url}  (POST ${agent.url}/runs)`);

  if (!process.env.OFFICE_LLM_URL) console.log('OFFICE_LLM_URL не задан: ctx.llm недоступен (задайте в .env.local)');

  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: path.join(agentDir, 'vite.config.ts'),
    root: path.join(agentDir, 'ui'),
    server: { port: 5173, proxy: Object.fromEntries(['/runs', '/manifest', '/health'].map((p) => [p, agent.url])) },
  });
  await vite.listen();
  vite.printUrls();

  const stop = async () => {
    await vite.close();
    await agent.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
