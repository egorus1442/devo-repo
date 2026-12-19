import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { safeName } from './files.js';
import type { AgentRunState } from './types.js';

/** Служебные файлы прогона в `<папка прогона>/.state/`: переживают перезапуск агента и не попадают в выдачу. */
export function createRunState(runDir: string): AgentRunState {
  const dir = path.join(runDir, '.state');
  return {
    async read(name) {
      try {
        return await readFile(path.join(dir, safeName(name)), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    async write(name, data) {
      const file = path.join(dir, safeName(name));
      await mkdir(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, data);
      await rename(tmp, file);
    },
  };
}
