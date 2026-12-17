import type { AgentContext } from '@office/agent-sdk';
import type { Budget } from '../budget';
import type { RunSettings } from '../input';
import type { TraceEvent } from '../reflection/trace';
import type { ReflectionRecord } from '../reflection/types';
import type { Deps } from '../research';
import type { SourceRegistry } from '../sources';
import type {
  Concept,
  ExtraSource,
  Fact,
  GroupId,
  Hypothesis,
  PlanQuestion,
  QueryLogEntry,
  ResearchMode,
  TaskSpec,
} from '../types';

/** Вид улики на Доске расследования. */
export type EvidenceKind = 'search' | 'calc' | 'weather' | 'terrain' | 'events' | 'geolocate';

/** Префикс сквозного идентификатора улики на Доске: S — поиск, C — расчёты, E — среда/погода/события. */
export type EvidencePrefix = 'S' | 'C' | 'E';

/** Структурированная улика на Доске расследования. */
export interface EvidenceItem {
  /** Сквозной идентификатор улики по префиксу ('S1', 'C1', 'E1' и т.д.). */
  id: string;
  kind: EvidenceKind;
  title: string;
  /** Сжатая точная выжимка фактов, чисел или профилей для Доски и финального отчёта. */
  summary: string;
  /** С какими проверяемыми версиями (H1…H5) связана улика. */
  hypothesisIds?: string[];
  /** Связанные веб-источники (Source.id из общего SourceRegistry). */
  sourceIds?: number[];
  /** Точные серии чисел и параметров для таблиц и SVG-графиков. */
  data?: Record<string, unknown>;
  /** `counter` — улика из проверки «почему это неверно» (поиск опровержений версии). */
  stance?: 'counter';
}

export type ToolCallStatus = 'ok' | 'empty' | 'timeout' | 'error';

export interface ToolCallResult {
  status: ToolCallStatus;
  summary: string;
  evidence: EvidenceItem[];
  /** Технические детали для журнала запуска (ctx.log). */
  notes?: string[];
  /** Пользовательские примечания при критичном сбое. */
  notices?: string[];
}

/** Запись об одном выполненном вызове модуля-помощника в цикле Главного агента. */
export interface ToolHistoryEntry {
  step: number;
  tool: string;
  reason: string;
  status: ToolCallStatus;
  summary: string;
  evidenceIds: string[];
  durationMs: number;
}

/** Общая Доска расследования, вокруг которой работает цикл Главного агента. */
export interface InvestigationState {
  mode: ResearchMode;
  hypotheses: Hypothesis[];
  concepts: Concept[];
  languages: string[];
  assumptions: string[];
  sections: string[];
  extraSources: ExtraSource[];
  extraDomains: Partial<Record<GroupId, string[]>>;
  /** Единый сквозной реестр веб-источников на весь прогон. */
  registry: SourceRegistry;
  /** Все отправленные и запланированные поисковые вопросы за прогон. */
  questions: PlanQuestion[];
  /** Все извлечённые из веб-источников факты за прогон. */
  facts: Fact[];
  /** Журнал выполнения поисковых запросов. */
  entries: QueryLogEntry[];
  /** Улики всех модулей-помощников ([S..], [C..], [E..]). */
  evidence: EvidenceItem[];
  /** История вызовов модулей по шагам цикла. */
  toolHistory: ToolHistoryEntry[];
  /** Пользовательские примечания об ограничениях запуска. */
  notices: string[];
  /** Технические детали и диагностики для лога. */
  details: string[];
  skippedByTime: number;
  extractionFallbacks: number;
  extractionFailures: string[];
  pagesRead: number;
  /** Проходы модуля «Рефлексия» по волнам цикла. */
  reflections: ReflectionRecord[];
  /** Структурированная трассировка волн, решений гейта и follow-up. */
  trace: TraceEvent[];
}

/** Контекст выполнения одного вызова модуля-помощника. */
export interface ToolExecutionContext {
  ctx: AgentContext;
  deps: Deps;
  spec: TaskSpec;
  settings: RunSettings;
  budget: Budget;
  signal: AbortSignal;
  state: InvestigationState;
  nextEvidenceId: (prefix: EvidencePrefix) => string;
  progress: (percent: number, text: string) => void;
  log: (text: string) => void;
}

/** Единый контракт подключаемого модуля-помощника Главного агента. */
export interface ToolModule<TRaw = Record<string, unknown>, TClean = Record<string, unknown>> {
  id: string;
  title: string;
  /** Краткое описание возможностей и JSON-схемы `args` для промпта Главного агента. */
  promptCard: string;
  defaultTimeoutMs?: number;
  isAvailable(toolCtx: ToolExecutionContext): boolean;
  /** Обезличивание и валидация аргументов перед выполнением вызова. */
  blindInput(rawArgs: TRaw, spec: TaskSpec, state: InvestigationState): TClean;
  run(cleanArgs: TClean, toolCtx: ToolExecutionContext): Promise<ToolCallResult>;
}
