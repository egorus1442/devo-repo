import { calculate } from './compute.js';
import { createFiles } from './files.js';
import { renderDocument, type DocumentSpec } from './documents/document.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentLlm, AgentTools } from './types.js';
export { speechStatus, transcribe } from './speech/service.js';

/** Точка входа панели в установленную сборку SDK. Для пробных вызовов используется временная рабочая папка. */
export async function preview(id: string, input: DocumentSpec | string, file?: { name: string; data: Buffer }) {
  const dir = await mkdtemp(join(tmpdir(), 'office-doc-'));
  try {
    const files = createFiles(dir, dir);
    if (file) await files.write(file.name, file.data);
    if (id === 'documents.read' && file) return { text: await files.readText(file.name) };
    const data = await renderDocument(id === 'documents.docx' ? 'docx' : 'pdf', input, files.read);
    return {
      base64: data.toString('base64'),
      text: id === 'documents.docx' ? await files.readText(await files.write('preview.docx', data)) : undefined,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function previewCalc(
  input: Parameters<typeof calculate>[0],
  llm: AgentLlm,
  runPython: AgentTools['runPython'],
  signal: AbortSignal,
  file?: { name: string; data: Buffer },
) {
  const dir = await mkdtemp(join(tmpdir(), 'office-calc-'));
  try {
    const files = createFiles(dir, dir);
    if (file) await files.write(file.name, file.data);
    return await calculate({ ...input, tableAttachment: file?.name }, { llm, files, tools: { runPython }, signal });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
