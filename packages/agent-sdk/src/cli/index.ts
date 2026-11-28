import path from 'node:path';
import { parseArgs } from 'node:util';
import { runAcceptance, writeReport } from './acceptance.js';
import { runBuild } from './build.js';
import { createAgent } from './create.js';
import { runDev } from './dev.js';
import { loadEnvLocal } from './env.js';
import { loadDefinition } from './load.js';
import { validateAgent } from './validate.js';

const USAGE = `office-agent <команда>

  create <slug> --name <имя> --description <описание>   создать агента из template/
  dev                                                   локальный запуск агента и UI (vite)
  build                                                 сборка dist/handler.js и ui/dist
  validate                                              манифест, requirements/, запрещённые импорты
  test:acceptance                                       приёмочные тесты по requirements/examples

Опция --dir <папка агента> (по умолчанию текущая).`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      description: { type: 'string' },
      dir: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, arg] = positionals;
  if (!command || values.help) {
    console.log(USAGE);
    return command ? 0 : 2;
  }

  if (command === 'create') {
    if (!arg) throw new Error('Укажите slug: office-agent create <slug> --name "..." --description "..."');
    const target = createAgent({ slug: arg, name: values.name ?? arg, description: values.description ?? '' });
    console.log(`Создано: ${path.relative(process.cwd(), target) || target}\nДальше: npm install, затем в папке агента npx office-agent dev`);
    return 0;
  }

  const agentDir = path.resolve(values.dir ?? process.cwd());
  process.chdir(agentDir);
  loadEnvLocal(agentDir);

  switch (command) {
    case 'validate': {
      const { errors } = await validateAgent(agentDir);
      if (errors.length > 0) {
        console.error(`validate: ${errors.length} замечаний\n${errors.map((e) => `  - ${e}`).join('\n')}`);
        return 1;
      }
      console.log('validate: ок');
      return 0;
    }
    case 'test:acceptance': {
      const report = await runAcceptance(agentDir, await loadDefinition(agentDir));
      writeReport(agentDir, report);
      for (const c of report.cases) console.log(`${c.passed ? '✓' : '✗'} ${c.id}: ${c.reason}`);
      console.log(report.passed ? 'Приёмка пройдена' : 'Приёмка НЕ пройдена');
      return report.passed ? 0 : 1;
    }
    case 'dev':
      await runDev(agentDir);
      return -1; // процесс остаётся жить
    case 'build':
      await runBuild(agentDir);
      return 0;
    default:
      console.error(`Неизвестная команда: ${command}\n\n${USAGE}`);
      return 2;
  }
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
