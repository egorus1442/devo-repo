import type { InterviewState } from '../types.js';

/** Служебный блок состояния в конце MD: `<!-- tz-builder:state {JSON} -->`. */
export const SERVICE_BLOCK_RE = /<!-- tz-builder:state ([\s\S]*?) -->/;

/**
 * Блок с состоянием без lastHits (содержимое RAG не сохраняем); `--` в JSON экранируется.
 * `visibleText` — текст версии над блоком: по нему видно, правил ли его человек после выпуска.
 */
export function serviceBlock(state: InterviewState, visibleText?: string): string {
  const rest: Partial<InterviewState> & { visibleText?: string } = { ...state };
  delete rest.lastHits;
  if (visibleText !== undefined) rest.visibleText = visibleText;
  const json = JSON.stringify(rest).replace(/--/g, '\\u002d\\u002d').replace(/>/g, '\\u003e');
  return `<!-- tz-builder:state ${json} -->`;
}

/** Удаляет служебный блок (и пустые строки перед ним). */
export function stripServiceBlock(md: string): string {
  return md.replace(/\s*<!-- tz-builder:state [\s\S]*?-->/g, '').trimEnd() + '\n';
}

function looksLikeState(v: unknown): v is InterviewState {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    Array.isArray(o.facts) &&
    typeof o.sections === 'object' &&
    o.sections !== null &&
    !Array.isArray(o.sections) &&
    typeof o.version === 'number'
  );
}

/** Состояние и выпущенный текст из служебного блока; нет блока, битый JSON или не та форма → null. */
export function readServiceBlock(md: string): { state: InterviewState; visibleText?: string } | null {
  const m = SERVICE_BLOCK_RE.exec(md);
  if (!m) return null;
  try {
    const parsed: unknown = JSON.parse(m[1]!);
    if (!looksLikeState(parsed)) return null;
    const { visibleText, ...state } = parsed as InterviewState & { visibleText?: unknown };
    return { state, ...(typeof visibleText === 'string' ? { visibleText } : {}) };
  } catch {
    return null;
  }
}

export function parseServiceBlock(md: string): InterviewState | null {
  return readServiceBlock(md)?.state ?? null;
}
