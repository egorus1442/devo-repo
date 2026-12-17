import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildRunnerSource } from './pythonRunner.js';
import type { RunPythonOptions, RunPythonResult } from './types.js';

export const DEFAULT_PYTHON_TIMEOUT_MS = 15_000;
export const MAX_PYTHON_TIMEOUT_MS = 120_000;
export const DEFAULT_PYTHON_MEMORY_MB = 512;
const MAX_OUTPUT_BYTES = 64 * 1024;
const TRUNCATED_NOTE = '\n…[вывод обрезан до 64 КБ]';

class OutputBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  push(chunk: Buffer): void {
    if (this.size >= MAX_OUTPUT_BYTES) {
      this.truncated = true;
      return;
    }
    const room = MAX_OUTPUT_BYTES - this.size;
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (part.length < chunk.length) this.truncated = true;
    this.chunks.push(part);
    this.size += part.length;
  }

  toString(): string {
    const text = Buffer.concat(this.chunks).toString('utf8');
    return this.truncated ? text + TRUNCATED_NOTE : text;
  }
}

function parseLastJsonLine(stdout: string): unknown {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return undefined;
  try {
    return JSON.parse(last);
  } catch {
    return undefined;
  }
}

/**
 * Песочница Python для точных расчётов: отдельный процесс `python3 -I -B` во временной папке,
 * пустое окружение (ни одной переменной контейнера), лимиты памяти/CPU, блок сети/процессов/файлов вне папки.
 */
export function createRunPython(params: {
  signal: AbortSignal;
  redact: (text: string) => string;
  pythonBin?: string;
}): (opts: RunPythonOptions) => Promise<RunPythonResult> {
  const { signal: runSignal, redact } = params;
  const pythonBin = params.pythonBin ?? 'python3';
  // Процессы Python в прогоне идут строго по одному: несколько параллельных по 512 МБ переполнят память контейнера.
  let queue: Promise<unknown> = Promise.resolve();

  return (opts: RunPythonOptions): Promise<RunPythonResult> => {
    const next = queue.then(() => runOne(opts));
    queue = next.catch(() => undefined);
    return next;
  };

  async function runOne(opts: RunPythonOptions): Promise<RunPythonResult> {
    const started = Date.now();
    const timeoutMs = Math.max(
      100,
      Math.min(MAX_PYTHON_TIMEOUT_MS, Math.round(opts.timeoutMs ?? DEFAULT_PYTHON_TIMEOUT_MS)),
    );
    const maxMemoryMb = Math.max(64, Math.min(4096, Math.round(opts.maxMemoryMb ?? DEFAULT_PYTHON_MEMORY_MB)));
    const fail = (msg: string, extra: Partial<RunPythonResult> = {}): RunPythonResult => ({
      ok: false,
      exitCode: null,
      stdout: '',
      stderr: redact(msg),
      durationMs: Date.now() - started,
      ...extra,
    });

    if (typeof opts.code !== 'string' || !opts.code.trim()) return fail('Пустой код Python');
    if (runSignal.aborted || opts.signal?.aborted) {
      return fail('Запуск Python отменён: прогон уже остановлен', { timedOut: true });
    }

    let dir: string | null = null;
    try {
      dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'calc-py-')));
      await writeFile(path.join(dir, 'input.json'), JSON.stringify(opts.input ?? {}), { mode: 0o600 });
      await writeFile(path.join(dir, 'user_code.py'), opts.code, { mode: 0o600 });
      await writeFile(
        path.join(dir, 'runner.py'),
        buildRunnerSource({ maxMemoryMb, cpuSeconds: timeoutMs / 1000 + 1 }),
        { mode: 0o600 },
      );

      const stdout = new OutputBuffer();
      const stderr = new OutputBuffer();
      let timedOut = false;
      const workDir = dir;

      const exitCode = await new Promise<number | null>((resolve) => {
        const child = spawn(pythonBin, ['-I', '-B', 'runner.py'], {
          cwd: workDir,
          env: {
            PATH: '/usr/local/bin:/usr/bin:/bin',
            HOME: workDir,
            TMPDIR: workDir,
            PYTHONIOENCODING: 'utf-8',
            PYTHONDONTWRITEBYTECODE: '1',
            // Однопоточный BLAS: иначе RLIMIT_AS ломается на резервировании памяти под потоки.
            OPENBLAS_NUM_THREADS: '1',
            OMP_NUM_THREADS: '1',
            MKL_NUM_THREADS: '1',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const kill = () => {
          timedOut = true;
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        };
        const timer = setTimeout(kill, timeoutMs);
        runSignal.addEventListener('abort', kill, { once: true });
        opts.signal?.addEventListener('abort', kill, { once: true });
        let settled = false;
        const done = (code: number | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          runSignal.removeEventListener('abort', kill);
          opts.signal?.removeEventListener('abort', kill);
          resolve(code);
        };
        child.stdout.on('data', (c: Buffer) => stdout.push(c));
        child.stderr.on('data', (c: Buffer) => stderr.push(c));
        child.on('error', (err) => {
          stderr.push(Buffer.from(`Не удалось запустить ${pythonBin}: ${err.message}`));
          done(null);
        });
        child.on('close', (code) => done(code));
      });

      const out = redact(stdout.toString());
      const errText = redact(stderr.toString());
      let result: unknown;
      try {
        result = JSON.parse(await readFile(path.join(workDir, 'result.json'), 'utf8'));
      } catch {
        result = undefined;
      }
      if (result === undefined && exitCode === 0 && !timedOut) result = parseLastJsonLine(out);

      return {
        ok: exitCode === 0 && !timedOut,
        exitCode,
        stdout: out,
        stderr: timedOut ? `${errText}${errText ? '\n' : ''}Превышено время выполнения (${timeoutMs} мс)` : errText,
        ...(result !== undefined ? { result } : {}),
        ...(timedOut ? { timedOut: true } : {}),
        durationMs: Date.now() - started,
      };
    } catch (err) {
      return fail(`Ошибка песочницы Python: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
