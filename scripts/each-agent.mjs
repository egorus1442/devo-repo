// Запускает команду CLI office-agent в каждом агенте (или только в изменённых: --changed).
import { spawnSync, execSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'packages/agent-sdk/bin/office-agent.mjs');
const args = process.argv.slice(2);
const changedOnly = args.includes('--changed');
const command = args.find((a) => !a.startsWith('--'));
if (!command) {
  console.error('Использование: each-agent.mjs <validate|test:acceptance> [--changed]');
  process.exit(2);
}

const all = readdirSync(path.join(root, 'agents'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(root, 'agents', d.name, 'agent.json')))
  .map((d) => d.name)
  .sort();

function changedAgents() {
  const base = process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA || process.env.CI_COMMIT_BEFORE_SHA;
  if (!base || /^0+$/.test(base)) return all;
  const files = execSync(`git diff --name-only ${base} HEAD`, { cwd: root, encoding: 'utf8' }).split('\n');
  const shared = files.some((f) => /^(packages|template)\//.test(f) || f === 'Dockerfile.agent');
  if (shared) return all;
  const slugs = new Set(files.map((f) => /^agents\/([^/]+)\//.exec(f)?.[1]).filter(Boolean));
  return all.filter((s) => slugs.has(s));
}

const slugs = changedOnly ? changedAgents() : all;
if (slugs.length === 0) console.log('Нет агентов для проверки');
let failed = false;
for (const slug of slugs) {
  console.log(`\n=== ${slug}: ${command} ===`);
  const res = spawnSync(process.execPath, [cli, command], {
    cwd: path.join(root, 'agents', slug),
    stdio: 'inherit',
  });
  if (res.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
