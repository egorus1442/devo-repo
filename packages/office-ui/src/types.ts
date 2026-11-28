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
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed';

export interface RunView {
  id: string;
  status: RunStatus;
  progress: { percent: number; text: string };
  logs: string[];
  output: Record<string, unknown> | null;
  error: string | null;
  files?: string[];
  createdAt: string;
  updatedAt: string;
}

export type FormValues = Record<string, string | number | boolean | File | null | undefined>;
