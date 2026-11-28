import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SLUG_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
const BINARY_EXT = new Set(['.xlsx', '.docx', '.pdf', '.png', '.jpg', '.ico']);

/** Корень репозитория агентов: ближайший предок cwd с template/ и agents/, иначе рядом с SDK. */
export function findRepoRoot(from = process.cwd()): string {
  let dir = path.resolve(from);
  for (;;) {
    if (existsSync(path.join(dir, 'template', 'agent.json')) && existsSync(path.join(dir, 'agents'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
}

function substitute(dir: string, values: Record<string, string>): void {
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) {
      substitute(file, values);
      continue;
    }
    if (BINARY_EXT.has(path.extname(entry).toLowerCase())) continue;
    const isJson = entry.endsWith('.json');
    let text = readFileSync(file, 'utf8');
    for (const [key, value] of Object.entries(values)) {
      text = text.split(key).join(isJson ? JSON.stringify(value).slice(1, -1) : value);
    }
    writeFileSync(file, text);
  }
}

export function createAgent(params: { slug: string; name: string; description: string; root?: string }): string {
  const { slug, name, description } = params;
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(`Недопустимый slug «${slug}»: строчные латинские буквы, цифры и дефис, начинается с буквы (2–48 символов)`);
  }
  const root = params.root ?? findRepoRoot();
  const target = path.join(root, 'agents', slug);
  if (existsSync(target)) throw new Error(`Папка agents/${slug} уже существует`);
  cpSync(path.join(root, 'template'), target, {
    recursive: true,
    filter: (src) => !/(^|[\\/])(node_modules|dist|\.data|\.office-cache)([\\/]|$)/.test(src),
  });
  substitute(target, { __SLUG__: slug, __NAME__: name, __DESCRIPTION__: description });
  return target;
}
