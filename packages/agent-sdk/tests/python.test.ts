import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createTestContext } from '../src/testing.js';

function hasPython(): boolean {
  try {
    execFileSync('python3', ['-c', 'print(1)'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasPython())('ctx.tools.runPython (песочница calc)', () => {
  const ctx = createTestContext({ env: { SECRET_TOKEN: 'super-secret-value-123' } });

  it('считает через INPUT/RESULT и чистит NaN/Infinity', async () => {
    const r = await ctx.tools.runPython({
      code: "import math, json, statistics\nv = INPUT['v']\nRESULT = {'e': round(v * v / 2, 3), 'mean': statistics.mean(INPUT['xs']), 'nan': float('nan'), 'inf': math.inf}",
      input: { v: 10, xs: [1, 2, 3] },
    });
    expect(r.ok).toBe(true);
    expect(r.result).toEqual({ e: 50, mean: 2, nan: null, inf: 'Infinity' });
  });

  it('берёт JSON из последней строки stdout, если RESULT не задан', async () => {
    const r = await ctx.tools.runPython({ code: 'import json\nprint("x")\nprint(json.dumps({"a": 1}))' });
    expect(r.result).toEqual({ a: 1 });
  });

  it('не передаёт переменные окружения и секреты', async () => {
    const r = await ctx.tools.runPython({ code: 'import os\nRESULT = sorted(os.environ.keys())' });
    expect(r.ok).toBe(true);
    const keys = r.result as string[];
    expect(keys).not.toContain('SECRET_TOKEN');
    // Ни одна переменная хоста не протекает (macOS-шим xcrun может добавить свои SDKROOT/CPATH и т.п.).
    const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'PYTHONIOENCODING', 'PYTHONDONTWRITEBYTECODE']);
    const leaked = keys.filter((k) => !allowed.has(k) && process.env[k] !== undefined && !/^(LC_CTYPE|__CF_|SDKROOT|CPATH|LIBRARY_PATH|MANPATH)/.test(k));
    expect(leaked).toEqual([]);
  });

  it('блокирует сеть, подпроцессы и файлы вне песочницы', async () => {
    const r = await ctx.tools.runPython({
      code: [
        'import socket, subprocess, os, io',
        'out = {}',
        'def t(name, fn):',
        '    try:',
        '        fn(); out[name] = "allowed"',
        '    except PermissionError as e:',
        '        out[name] = "blocked"',
        't("socket", lambda: socket.socket())',
        't("conn", lambda: socket.create_connection(("1.1.1.1", 80)))',
        't("popen", lambda: subprocess.run(["ls"]))',
        't("system", lambda: os.system("ls"))',
        't("passwd", lambda: open("/etc/passwd").read())',
        't("osopen", lambda: os.open("/etc/hosts", os.O_RDONLY))',
        't("fileio", lambda: io.FileIO("/etc/hosts").read())',
        't("home", lambda: os.listdir(os.path.expanduser("~/..")))',
        't("write_out", lambda: open("/tmp/calc-escape.txt", "w").write("x"))',
        'open("local.txt", "w").write("ok")',
        'out["local"] = open("local.txt").read()',
        'RESULT = out',
      ].join('\n'),
    });
    expect(r.ok).toBe(true);
    const out = r.result as Record<string, string>;
    for (const k of ['socket', 'conn', 'popen', 'system', 'passwd', 'osopen', 'fileio', 'home', 'write_out']) {
      expect(out[k], k).toBe('blocked');
    }
    expect(out.local).toBe('ok');
  });

  it('запускает параллельные вызовы строго по очереди', async () => {
    const code = 'import time\nstart = time.time()\ntime.sleep(0.3)\nRESULT = {"start": start, "end": time.time()}';
    const runs = await Promise.all([1, 2, 3].map(() => ctx.tools.runPython({ code })));
    const spans = runs.map((r) => r.result as { start: number; end: number }).sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i += 1) {
      expect(spans[i]!.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
    }
  });

  it('убивает бесконечный цикл по таймауту', async () => {
    const r = await ctx.tools.runPython({ code: 'while True:\n    pass', timeoutMs: 800 });
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(5000);
  });
});
