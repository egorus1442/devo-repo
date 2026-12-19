import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../manifest.js';
import type { AgentManifest } from '../types.js';

export interface ValidateResult {
  errors: string[];
}

const methods: Record<string, string> = {
  'documents.pdf': 'documents.pdf',
  'documents.docx': 'documents.docx',
  'documents.ocr': 'ocr',
  'documents.read': 'documents.read',
  'audio.transcribe': 'audio',
  'compute.calculate': 'compute',
  'web.search': 'web',
  'web.extract': 'web',
  'embeddings.embed': 'embeddings',
};

const REQUIRED_REQUIREMENTS = ['brief.md', 'acceptance.md'];

/** Конфиг ESLint берётся из SDK, а не из папки агента: ослабить правила в агенте нельзя. */
async function lint(agentDir: string): Promise<string[]> {
  const { ESLint } = await import('eslint');
  const configPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../eslint-config.js');
  const eslint = new ESLint({ cwd: agentDir, overrideConfigFile: configPath });
  const targets = ['src', 'ui'].filter((d) => existsSync(path.join(agentDir, d)));
  if (targets.length === 0) return [];
  const results = await eslint.lintFiles(targets.map((d) => `${d}/**/*.{ts,tsx}`));
  const errors: string[] = [];
  for (const r of results) {
    for (const m of r.messages) {
      if (m.severity === 2)
        errors.push(`${path.relative(agentDir, r.filePath)}:${m.line}:${m.column} ${m.message} (${m.ruleId ?? 'parse'})`);
    }
  }
  return errors;
}

export async function validateAgent(agentDir: string): Promise<ValidateResult> {
  const errors: string[] = [];

  const manifestPath = path.join(agentDir, 'agent.json');
  let manifest: AgentManifest | null = null;
  if (!existsSync(manifestPath)) errors.push('нет agent.json');
  else {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      const manifestErrors = validateManifest(parsed);
      errors.push(...manifestErrors.map((e) => `agent.json: ${e}`));
      if (manifestErrors.length === 0) manifest = parsed as AgentManifest;
    } catch (err) {
      errors.push(`agent.json: ${(err as Error).message}`);
    }
  }
  if (manifest && manifest.slug !== path.basename(agentDir)) {
    errors.push(`agent.json: slug «${manifest.slug}» не совпадает с именем папки «${path.basename(agentDir)}»`);
  }

  if (manifest?.capabilities) {
    const dir = path.join(agentDir, 'src');
    const files = existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : [];
    for (const name of files.filter((f) => /\.tsx?$/.test(f))) {
      const text = readFileSync(path.join(dir, name), 'utf8');
      for (const match of text.matchAll(/\bctx\.(\w+\.\w+)\s*\(/g)) {
        const key = methods[match[1]!];
        if (key && !manifest.capabilities.includes(key)) errors.push(name + ': добавьте ' + key + ' в capabilities');
      }
    }
  }

  if (!existsSync(path.join(agentDir, 'src', 'handler.ts'))) errors.push('нет src/handler.ts');

  const reqDir = path.join(agentDir, 'requirements');
  if (!existsSync(reqDir)) errors.push('нет папки requirements/');
  else {
    for (const f of REQUIRED_REQUIREMENTS) {
      if (!existsSync(path.join(reqDir, f))) errors.push(`requirements/${f} отсутствует`);
    }
    const examplesDir = path.join(reqDir, 'examples');
    const examples = existsSync(examplesDir)
      ? readdirSync(examplesDir).filter((d) => statSync(path.join(examplesDir, d)).isDirectory())
      : [];
    if (examples.length === 0) errors.push('requirements/examples/ не содержит ни одного примера');
    for (const id of examples) {
      if (!existsSync(path.join(examplesDir, id, 'case.json')))
        errors.push(`requirements/examples/${id}/case.json отсутствует`);
    }
  }

  errors.push(...(await lint(agentDir)));
  return { errors };
}
