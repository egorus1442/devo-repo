import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAgent } from '../src/cli/create.js';
import { validateAgent } from '../src/cli/validate.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Копия template/ и agents во временной папке, чтобы не трогать репозиторий. */
let sandbox: string;
let agentDir: string;
beforeAll(() => {
  sandbox = mkdtempSync(path.join(os.tmpdir(), 'office-validate-'));
  cpSync(path.join(repoRoot, 'template'), path.join(sandbox, 'template'), { recursive: true });
  mkdirSync(path.join(sandbox, 'agents'));
  agentDir = createAgent({ slug: 'demo-x', name: 'Демо "кавычки"', description: 'описание', root: sandbox });
});

function withSrc(file: string, code: string, fn: () => Promise<void>) {
  return async () => {
    const target = path.join(agentDir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    const before = (() => {
      try {
        return readFileSync(target);
      } catch {
        return null;
      }
    })();
    writeFileSync(target, code);
    try {
      await fn();
    } finally {
      if (before) writeFileSync(target, before);
      else rmSync(target);
    }
  };
}

describe('create', () => {
  it('подставляет slug, имя и описание (с экранированием JSON)', () => {
    const manifest = JSON.parse(readFileSync(path.join(agentDir, 'agent.json'), 'utf8')) as { slug: string; name: string };
    expect(manifest.slug).toBe('demo-x');
    expect(manifest.name).toBe('Демо "кавычки"');
    expect(readFileSync(path.join(agentDir, 'package.json'), 'utf8')).toContain('@agents/demo-x');
  });

  it('отклоняет плохой slug и существующую папку', () => {
    expect(() => createAgent({ slug: 'Bad', name: 'x', description: '', root: sandbox })).toThrow(/slug/);
    expect(() => createAgent({ slug: 'demo-x', name: 'x', description: '', root: sandbox })).toThrow(/уже существует/);
  });
});

describe('validate', () => {
  it('шаблон проходит', async () => {
    expect((await validateAgent(agentDir)).errors).toEqual([]);
  });

  it('fetch в src/ — ошибка', withSrc('src/bad.ts', "export const x = () => fetch('http://x');\n", async () => {
    const { errors } = await validateAgent(agentDir);
    expect(errors.join('\n')).toMatch(/bad\.ts.*fetch/);
  }));

  it('ctx.tools.fetch и ctx.askQuestions в src/ разрешены', withSrc(
    'src/ok-tools.ts',
    "import type { AgentContext } from '@office/agent-sdk';\nexport async function step(ctx: AgentContext) {\n  await ctx.askQuestions([{ id: 'q1', question: 'Дата?' }]);\n  const res = await ctx.tools.fetch('https://api.open-meteo.com/v1/forecast');\n  return res.json();\n}\n",
    async () => {
      expect((await validateAgent(agentDir)).errors).toEqual([]);
    },
  ));

  it('axios, process.env и globalThis.fetch в src/ — ошибки', withSrc(
    'src/bad.ts',
    "import axios from 'axios';\nexport const a = axios;\nexport const k = process.env.KEY;\nexport const f = globalThis.fetch;\n",
    async () => {
      const text = (await validateAgent(agentDir)).errors.join('\n');
      expect(text).toContain('axios');
      expect(text).toContain('process.env');
      expect(text).toContain('globalThis.fetch');
    },
  ));

  it('в ui/ запрещены сторонние импорты и css', withSrc(
    'ui/Bad.tsx',
    "import lodash from 'lodash';\nimport './own.css';\nimport { AgentApp } from '@office/office-ui';\nimport { useState } from 'react';\nexport const a = [lodash, AgentApp, useState];\n",
    async () => {
      const { errors } = await validateAgent(agentDir);
      expect(errors.filter((e) => e.includes('ui/Bad.tsx'))).toHaveLength(2);
    },
  ));

  it('fetch в tests/ и ui/ разрешён правилами src (не ломает)', withSrc('tests/ok.ts', "export const f = () => fetch('x');\n", async () => {
    expect((await validateAgent(agentDir)).errors).toEqual([]);
  }));

  it('нет requirements/ и битый манифест — ошибки', async () => {
    const broken = createAgent({ slug: 'broken', name: 'x', description: '', root: sandbox });
    rmSync(path.join(broken, 'requirements'), { recursive: true });
    writeFileSync(path.join(broken, 'agent.json'), '{"slug":"broken"}');
    const text = (await validateAgent(broken)).errors.join('\n');
    expect(text).toContain('requirements/');
    expect(text).toContain('agent.json');
  });
});
