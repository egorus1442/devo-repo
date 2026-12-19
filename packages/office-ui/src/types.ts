/** Клиентская копия контракта SDK (GET /manifest, GET /runs/:id): UI-кит не зависит от агентского SDK. */
export interface ManifestField {
  type: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: string[];
  items?: ManifestField;
  default?: unknown;
}

export interface ManifestObjectSchema {
  type: 'object';
  properties: Record<string, ManifestField>;
  required?: string[];
}

export interface AgentManifest {
  schemaVersion: 1;
  slug: string;
  name: string;
  description: string;
  input: ManifestObjectSchema;
  output: ManifestObjectSchema;
  allowedHosts?: string[];
  tools?: { allowedHosts?: string[]; fetchTimeoutMs?: number };
  limits?: { cpu?: number; memoryMb?: number; runTimeoutSec?: number };
}

export type RunStatus = 'queued' | 'running' | 'needs_input' | 'done' | 'failed';

export interface RunQuestion {
  id: string;
  question: string;
  hint?: string;
  options?: string[];
  required?: boolean;
  placeholder?: string;
}

export interface RunReplyPayload {
  answers?: Record<string, string>;
  skipped?: boolean;
  comment?: string;
  files?: File[];
}

export interface RunView {
  id: string;
  status: RunStatus;
  progress: { percent: number; text: string };
  logs: string[];
  output: Record<string, unknown> | null;
  error: string | null;
  files?: string[];
  questions?: RunQuestion[];
  questionPrompt?: string | null;
  answers?: Record<string, string>;
  /** Входные данные запуска (файлы — именами). */
  input?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type FormValues = Record<string, string | number | boolean | File | File[] | null | undefined>;
