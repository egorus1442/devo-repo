import type { AgentContext } from '@office/agent-sdk';
import { buildMultimodalUserContent, formatAttachmentsForPrompt } from './attachments';
import { type Budget, formatDuration, SYNTH_MAX_MS, SYNTH_RESERVE_MS } from './budget';
import { shorten, spreadFacts } from './extract';
import type { RunSettings } from './input';
import { asString, asStringArray, chatJson } from './llmJson';
import { fallbackHypotheses, mergeAssumptions, parseHypotheses } from './orchestrator';
import { finalizePlan } from './plan';
import {
  createTracer,
  createWaveController,
  type NextWaveInput,
  type ReflectionConfig,
  resolveReflectionConfig,
  runReflection,
  type StopCause,
  takeSnapshot,
  type WaveCall,
} from './reflection';
import type { Deps } from './research';
import { SourceRegistry } from './sources';
import { DEFAULT_TOOLS, getAvailableTools } from './tools/registry';
import type {
  EvidencePrefix,
  InvestigationState,
  ToolExecutionContext,
  ToolHistoryEntry,
  ToolModule,
} from './tools/types';
import type { Hypothesis, ResearchPlan, TaskSpec } from './types';

export const SUPERVISOR_STEP_LIMIT_MS = 300_000;
const MAX_CALLS_PER_STEP = 4;
const DEFAULT_TOOL_TIMEOUT_MS = 60_000;
const MAX_SOURCES = 200;

type PlannedToolCall = WaveCall;

/** Вызовы волны: follow-up Рефлексии идут первыми, Главный агент дополняет их до лимита вызовов на волну. */
export function mergeWaveCalls(reflectionCalls: readonly PlannedToolCall[], supervisorCalls: readonly PlannedToolCall[]): PlannedToolCall[] {
  return [...reflectionCalls, ...supervisorCalls].slice(0, MAX_CALLS_PER_STEP);
}

export function createInitialState(spec: TaskSpec, settings: RunSettings): InvestigationState {
  return {
    mode: spec.mode,
    hypotheses: [],
    concepts: [],
    languages: [...settings.explicitLanguages],
    assumptions: mergeAssumptions([], spec.assumptions),
    sections: [],
    extraSources: [],
    extraDomains: {},
    registry: new SourceRegistry(MAX_SOURCES),
    questions: [],
    facts: [],
    entries: [],
    evidence: [],
    toolHistory: [],
    notices: [],
    details: [],
    skippedByTime: 0,
    extractionFallbacks: 0,
    extractionFailures: [],
    pagesRead: 0,
    reflections: [],
    trace: [],
  };
}

/** Преобразует состояние Доски расследования в ResearchPlan для этапа синтеза и выходного контракта. */
export function stateToPlan(state: InvestigationState, settings: RunSettings): ResearchPlan {
  if (state.languages.length > 0) {
    return {
      questions: state.questions,
      languages: state.languages,
      concepts: state.concepts,
      assumptions: state.assumptions,
      sections: state.sections,
      extraSources: state.extraSources,
      extraDomains: state.extraDomains,
      notes: [],
      ...(state.hypotheses.length > 0 ? { hypotheses: state.hypotheses } : {}),
    };
  }
  const fallback = finalizePlan(null, settings);
  return {
    questions: state.questions,
    languages: fallback.languages,
    concepts: state.concepts.length > 0 ? state.concepts : fallback.concepts,
    assumptions: mergeAssumptions(fallback.assumptions, state.assumptions),
    sections: state.sections.length > 0 ? state.sections : fallback.sections,
    extraSources: state.extraSources,
    extraDomains: state.extraDomains,
    notes: [],
    ...(state.hypotheses.length > 0 ? { hypotheses: state.hypotheses } : {}),
  };
}

/**
 * Обновление версий от Главного агента. Версии, которые он не упомянул (в том числе добавленные Рефлексией
 * при PIVOT), сохраняются: ответ агента уточняет Доску, а не перезаписывает её.
 */
function mergeSupervisorHypotheses(existing: Hypothesis[], raw: unknown, spec: TaskSpec): Hypothesis[] {
  const parsed = parseHypotheses(raw, spec, { padToMin: spec.mode === 'investigation' && existing.length === 0 });
  if (existing.length === 0) return parsed;
  const prevById = new Map(existing.map((h) => [h.id, h]));
  const parsedIds = new Set(parsed.map((h) => h.id));
  const kept = existing.filter((h) => !parsedIds.has(h.id));
  const updated = parsed.map((h) => {
    const prev = prevById.get(h.id);
    if (!prev) return h;
    return {
      id: h.id,
      title: h.title || prev.title,
      thesis: h.thesis || prev.thesis,
      verifyWhat: h.verifyWhat.length > 0 ? h.verifyWhat : prev.verifyWhat,
      ...(h.status ?? prev.status ? { status: h.status ?? prev.status } : {}),
      ...(h.verdictNote ?? prev.verdictNote ? { verdictNote: h.verdictNote ?? prev.verdictNote } : {}),
    };
  });
  return [...updated, ...kept].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

function parseToolCalls(value: unknown): PlannedToolCall[] {
  if (!Array.isArray(value)) return [];
  const out: PlannedToolCall[] = [];
  for (const item of value) {
    const obj = item as Record<string, unknown> | null;
    const tool = asString(obj?.tool ?? obj?.id ?? obj?.name, 40);
    if (!tool) continue;
    const reason = asString(obj?.reason ?? obj?.why, 200) || 'Проверка по плану Главного агента';
    const rawArgs = obj?.args;
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
    out.push({ tool, reason, args });
    if (out.length >= MAX_CALLS_PER_STEP) break;
  }
  return out;
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'TimeoutError' }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'TimeoutError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function isAbortLike(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}


function buildSupervisorMessages(
  spec: TaskSpec,
  settings: RunSettings,
  state: InvestigationState,
  availableTools: ToolModule[],
  wave: number,
  config: ReflectionConfig,
  pending: NextWaveInput | null,
): Parameters<typeof chatJson>[1] {
  const system = [
    'Ты — Главный агент-диспетчер аналитического расследования. Ты управляешь общей Доской расследования, выдвигаешь и обновляешь проверяемые версии (H1…H5), вызываешь модули-помощники и решаешь, когда данных достаточно для финального отчёта.',
    'Правила работы:',
    '- Приватность: никогда не передавай исходную формулировку задачи, имена фигурантов или закрытые детали в аргументы внешних модулей — дроби проверку на короткие нейтральные технические подзапросы.',
    '- Перед переходом к отчёту ("action": "write_report") без собранных данных обязательно сначала вызови доступные модули ("action": "call_tools"), если модули подключены и улик ещё нет.',
    '- На каждом шаге можно параллельно вызвать от 1 до 4 модулей. Для первичного охвата используй `deep_search` с `{"mode":"broad"}`, для добора конкретных деталей и проверки версий — `{"mode":"targeted","queries":[...]}` и расчётные/средовые модули.',
    '- В режиме `investigation` поддерживай 3–5 конкурирующих версий (H1…H5) и обновляй их `status` (`testing` | `supported` | `plausible` | `refuted`) и `verdictNote` по мере поступления улик.',
    '- После каждой волны модуль Рефлексии решает CONTINUE / STOP / PIVOT и сам ставит follow-up запросы в следующую волну. Не дублируй их: добавляй только недостающие вызовы (расчёты, среда, другие модули). "write_report" означает, что своих вызовов у тебя нет.',
    'Ответь строго JSON-объектом:',
    '{"action":"call_tools"|"write_report","hypotheses":[{"id":"H1","title":"…","thesis":"…","verifyWhat":["…"],"status":"testing","verdictNote":"…"}],"assumptions":["…"],"sections":["…"],"calls":[{"tool":"deep_search","reason":"…","args":{"mode":"broad"}}]}',
  ].join('\n');

  const attachmentsText = spec.attachments.length > 0 ? formatAttachmentsForPrompt(spec.attachments) : '';
  const hypLines =
    state.hypotheses.length > 0
      ? state.hypotheses.map(
          (h) =>
            `- [${h.id}] (${h.status ?? 'testing'}) ${h.title}: ${h.thesis}${h.verdictNote ? ` — вердикт: ${h.verdictNote}` : ''}`,
        )
      : ['пока не выдвинуты'];
  const historyLines =
    state.toolHistory.length > 0
      ? [
          'История вызовов модулей:',
          ...state.toolHistory.map(
            (h) =>
              `- [шаг ${h.step}] ${h.tool} (${h.status}, ${h.durationMs}мс): ${h.reason} -> ${shorten(h.summary, 220)}${
                h.evidenceIds.length > 0 ? ` [${h.evidenceIds.join(', ')}]` : ''
              }`,
          ),
        ]
      : ['История вызовов модулей: пока нет'];
  const evidenceLines =
    state.evidence.length > 0
      ? ['Собранные улики на Доске:', ...state.evidence.slice(-24).map((e) => `- [${e.id}] (${e.kind}) ${e.title}: ${shorten(e.summary, 260)}`)]
      : ['Собранные улики на Доске: пока нет'];
  const sampleFacts = spreadFacts(state.facts, 20);
  const factLines =
    sampleFacts.length > 0
      ? [`Извлечённые веб-факты (показано ${sampleFacts.length} из ${state.facts.length}):`, ...sampleFacts.map((f) => `- ${shorten(f.text, 220)}`)]
      : [];
  const toolLines =
    availableTools.length > 0
      ? ['Доступные модули:', ...availableTools.map((t) => t.promptCard)]
      : ['Доступные модули: нет подключённых модулей'];

  const lastReflection = state.reflections[state.reflections.length - 1];
  const reflectionLines = lastReflection
    ? [
        `Итог Рефлексии после волны ${lastReflection.wave}: ${lastReflection.gate.decision} — ${lastReflection.gate.reason}`,
        ...lastReflection.analysis.findings.map(
          (f) => `- [${f.id}] ${f.outcome}${f.note ? `: ${f.note}` : ''} (новых фактов ${f.newFacts}, улик ${f.newEvidenceIds.length})`,
        ),
        pending && pending.calls.length > 0
          ? `В этой волне автоматически выполнятся follow-up Рефлексии: ${pending.followUps.filter((f) => f.intent === 'verify').length} на подтверждение, ${pending.followUps.filter((f) => f.intent === 'falsify').length} на опровержение (deep_search).`
          : 'Follow-up Рефлексии на эту волну нет.',
      ]
    : [];

  const userText = [
    `Волна: ${wave} из ${config.maxWaves} · Режим: ${spec.mode} · Детализация: ${settings.detail}`,
    `Исходный запрос: ${spec.originalTopic}`,
    `Уточнённая цель: ${spec.objective}`,
    ...(spec.knownFacts.length > 0 ? ['Известные вводные:', ...spec.knownFacts.map((f) => `- ${f}`)] : []),
    ...(attachmentsText ? ['Вложения пользователя:', attachmentsText] : []),
    ...(state.assumptions.length > 0 ? [`Текущие допущения: ${state.assumptions.join(' ')}`] : []),
    'Текущие версии:',
    ...hypLines,
    ...historyLines,
    ...evidenceLines,
    ...factLines,
    ...reflectionLines,
    ...toolLines,
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: buildMultimodalUserContent(userText, spec.attachments) },
  ];
}

async function executeToolCalls(
  calls: PlannedToolCall[],
  step: number,
  baseCtx: Omit<ToolExecutionContext, 'signal'>,
  toolMap: Map<string, ToolModule>,
): Promise<void> {
  const { state, deps, budget, spec } = baseCtx;
  const tasks = calls.map(async (call) => {
    const tool = toolMap.get(call.tool);
    if (!tool) {
      return {
        entry: {
          step,
          tool: call.tool,
          reason: call.reason,
          status: 'error' as const,
          summary: `Модуль «${call.tool}» недоступен в текущем окружении.`,
          evidenceIds: [],
          durationMs: 0,
        } satisfies ToolHistoryEntry,
        notes: [`Шаг ${step}: запрошен недоступный модуль «${call.tool}».`],
        notices: [] as string[],
        evidence: [],
      };
    }
    const started = deps.now();
    const timeoutMs = tool.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const signal = budget.signalFor(timeoutMs);
    const toolCtx: ToolExecutionContext = { ...baseCtx, signal };
    try {
      const cleanArgs = tool.blindInput(call.args, spec, state);
      const res = await raceWithSignal(tool.run(cleanArgs, toolCtx), signal);
      const durationMs = Math.max(0, deps.now() - started);
      return {
        entry: {
          step,
          tool: call.tool,
          reason: call.reason,
          status: res.status,
          summary: res.summary,
          evidenceIds: res.evidence.map((e) => e.id),
          durationMs,
        } satisfies ToolHistoryEntry,
        notes: res.notes ?? [],
        notices:
          res.notices && res.notices.length > 0
            ? res.notices
            : res.status === 'timeout'
              ? [res.summary || `Модуль «${call.tool}» превысил лимит времени (${formatDuration(timeoutMs)}).`]
              : [],
        evidence: res.evidence,
      };
    } catch (err) {
      const durationMs = Math.max(0, deps.now() - started);
      const timedOut = isAbortLike(err) || signal.aborted;
      const status = timedOut ? ('timeout' as const) : ('error' as const);
      const msg = timedOut
        ? `Модуль «${call.tool}» превысил лимит времени (${formatDuration(timeoutMs)}).`
        : `Сбой модуля «${call.tool}»: ${asString((err as Error)?.message ?? String(err), 160) || 'неизвестная ошибка'}.`;
      return {
        entry: { step, tool: call.tool, reason: call.reason, status, summary: msg, evidenceIds: [], durationMs } satisfies ToolHistoryEntry,
        notes: [`Шаг ${step}: ${msg}`],
        notices: timedOut ? [msg] : ([] as string[]),
        evidence: [],
      };
    }
  });

  const settled = await Promise.allSettled(tasks);
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    const { entry, notes, notices, evidence } = item.value;
    state.evidence.push(...evidence);
    state.details.push(...notes);
    for (const notice of notices) {
      if (!state.notices.includes(notice)) state.notices.push(notice);
    }
    state.toolHistory.push(entry);
  }
}

export async function runInvestigationGraph(args: {
  spec: TaskSpec;
  settings: RunSettings;
  ctx: AgentContext;
  deps: Deps;
  budget: Budget;
  tools?: readonly ToolModule[];
  /** Настройки модуля «Рефлексия» (лимит волн, порог STOP подряд и т.д.); по умолчанию — DEFAULT_REFLECTION_CONFIG. */
  reflection?: Partial<ReflectionConfig>;
  progress: (percent: number, text: string) => void;
  log: (text: string) => void;
}): Promise<InvestigationState> {
  const { spec, settings, ctx, deps, budget, tools = DEFAULT_TOOLS, progress, log } = args;
  const config = resolveReflectionConfig(args.reflection);
  const state = createInitialState(spec, settings);
  const counters: Record<EvidencePrefix, number> = { S: 0, C: 0, E: 0 };
  const nextEvidenceId = (prefix: EvidencePrefix): string => {
    counters[prefix] += 1;
    return `${prefix}${counters[prefix]}`;
  };
  const baseCtx: Omit<ToolExecutionContext, 'signal'> = {
    ctx,
    deps,
    spec,
    settings,
    budget,
    state,
    nextEvidenceId,
    progress,
    log,
  };
  const currentTools = () => getAvailableTools({ ...baseCtx, signal: ctx.signal }, tools);

  if (!deps.llm.available) {
    if (spec.mode === 'investigation') state.hypotheses = fallbackHypotheses(spec);
    const available = currentTools();
    const toolMap = new Map(available.map((t) => [t.id, t]));
    if (deps.providers.length > 0 && toolMap.has('deep_search')) {
      await executeToolCalls(
        [{ tool: 'deep_search', reason: 'Сбор данных без LLM', args: { mode: 'broad' } }],
        1,
        baseCtx,
        toolMap,
      );
    }
    return state;
  }

  const controller = createWaveController(config);
  const tracer = createTracer(log, state.trace, { includeQueryText: config.traceQueryText });
  let pending: NextWaveInput | null = null;
  let stopCause: StopCause = 'wave_limit';
  let wave = 1;

  for (; ; wave += 1) {
    if (ctx.signal.aborted) {
      stopCause = 'aborted';
      break;
    }
    if (wave > 1 && budget.remaining() <= SYNTH_MAX_MS + SYNTH_RESERVE_MS) {
      stopCause = 'budget';
      break;
    }

    const available = currentTools();
    const toolMap = new Map(available.map((t) => [t.id, t]));
    const res = await chatJson(deps.llm, buildSupervisorMessages(spec, settings, state, available, wave, config, pending), {
      model: 'smart',
      temperature: 0.2,
      retries: 1,
      signal: budget.signalFor(SUPERVISOR_STEP_LIMIT_MS),
    });

    const canStartSearch = wave === 1 && toolMap.has('deep_search') && deps.providers.length > 0;
    let supervisorCalls: PlannedToolCall[] = [];
    if (ctx.signal.aborted) {
      stopCause = 'aborted';
      break;
    }
    if (!res.ok) {
      state.details.push(`Главный агент (волна ${wave}): ${res.reason}.`);
      if (wave === 1 && spec.mode === 'investigation' && state.hypotheses.length === 0) {
        state.hypotheses = fallbackHypotheses(spec);
      }
      if (!pending?.calls.length && !canStartSearch) {
        stopCause = 'supervisor_failed';
        break;
      }
    } else {
      if (Array.isArray(res.value.hypotheses) && res.value.hypotheses.length > 0) {
        state.hypotheses = mergeSupervisorHypotheses(state.hypotheses, res.value.hypotheses, spec);
      }
      state.assumptions = mergeAssumptions(state.assumptions, asStringArray(res.value.assumptions, 12, 260));
      const nextSections = asStringArray(res.value.sections, 12, 120);
      if (nextSections.length > 0) state.sections = nextSections;
      if (res.value.action !== 'write_report') supervisorCalls = parseToolCalls(res.value.calls);
    }

    const reflectionCalls = pending?.calls ?? [];
    let calls = mergeWaveCalls(reflectionCalls, supervisorCalls);
    // В первой волне ещё нет данных для отчёта. Пустое решение не должно завершать исследование.
    if (canStartSearch && !calls.some((call) => toolMap.has(call.tool))) {
      log('Главный агент не выбрал доступный модуль. Начинаю первичный поиск.');
      calls = [{ tool: 'deep_search', reason: 'Первичный сбор данных', args: { mode: 'broad' } }];
    }
    if (calls.length === 0) {
      stopCause = 'no_calls';
      break;
    }

    tracer.emit({
      type: 'wave.start',
      wave,
      calls: calls.map((c, i) => ({ tool: c.tool, source: i < reflectionCalls.length ? 'reflection' : 'supervisor' })),
    });
    log(`Волна ${wave} (${formatDuration(budget.elapsed())}): вызов модулей (${calls.map((c) => c.tool).join(', ')})`);
    const snapshot = takeSnapshot(state, wave);
    await executeToolCalls(calls, wave, baseCtx, toolMap);

    progress(78, `Рефлексия по итогам волны ${wave}`);
    const record = await runReflection({ wave, snapshot, spec, state, config, controller, tracer, llm: deps.llm, budget, log });
    const cause = controller.stopCause(wave);
    if (cause) {
      stopCause = cause;
      break;
    }
    pending = record.next;
  }
  tracer.emit({ type: 'reflection.stop', wave, cause: stopCause });

  if (spec.mode === 'investigation' && state.hypotheses.length === 0) {
    state.hypotheses = fallbackHypotheses(spec);
  }
  return state;
}
