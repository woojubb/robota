/**
 * Prompt execution helpers for InteractiveSession.
 *
 * Contains abort detection, tool-summary extraction, and prompt preparation utilities.
 */

import {
  foldCalls,
  isAbortFailure,
  randomId,
  SPAN_EVENTS,
  PROVIDER_FALLBACK_EVENTS,
  readModelFallbackNotice,
  TOOL_BODY_EVENTS,
  TOOL_QUEUE_EVENTS,
  TOOL_PERMISSION_EVENTS,
} from '@robota-sdk/agent-core';

import type { IExecutionResult, IToolSummary, IUsageSnapshot } from './types.js';
import type { IPromptFileReferenceRecord } from '../context/prompt-file-references.js';
import type {
  IContextWindowState,
  IModelFallbackNotice,
  TProviderCallObservation,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type {
  IHistoryEntry,
  ISpanCompletionEventData,
  IEventService,
  TEventListener,
} from '@robota-sdk/agent-core';
import type { ISpanEntry } from '@robota-sdk/agent-interface/analytics';
import type { ILivePromptQueueSummary } from '@robota-sdk/agent-interface/analytics';
import { LiveQueueSummary } from './interactive-session-queue-summary.js';

export { createUsageObservationEntry } from './interactive-session-usage-observation.js';

/** Detect an abort/cancel. A substring heuristic would report a provider
 * failure as the user's own cancellation; `isAbortFailure` owns the decision and says why. */
export function isAbortError(err: unknown): boolean {
  return isAbortFailure(err);
}

/**
 * Extract tool call summaries from a session history slice.
 *
 * Scans history entries from `historyBefore` onwards and collects tool call records from
 * assistant messages, cross-referenced against tool-result messages so each summary carries the
 * actual execution outcome: `'executed'` when the tool body ran and returned a result (the tool
 * message has `metadata.success === true`), `'not-executed'` when the call was refused before the
 * body ran (denied by a permission rule, argument-decode error, etc.).
 *
 * ID reuse across rounds is handled by matching the Nth requested call with the Nth result that
 * shares its ID: a per-ID ordered queue of outcomes is built from tool-result messages in document
 * order, then drained in the same order the assistant requested each call.
 */
function extractToolSummaries(history: TUniversalMessage[], historyBefore: number): IToolSummary[] {
  // First pass: build a per-ID queue of outcomes from tool-result messages (role === 'tool'),
  // preserving document order so the Nth result for a given ID matches the Nth request.
  const outcomeQueues = new Map<string, Array<'executed' | 'not-executed'>>();
  for (let i = historyBefore; i < history.length; i++) {
    const msg = history[i];
    if (msg?.role === 'tool') {
      // TypeScript narrows msg to IToolMessage here; toolCallId is string.
      const id = msg.toolCallId;
      const success = (msg.metadata as Record<string, unknown> | undefined)?.['success'];
      const outcome: 'executed' | 'not-executed' = success === true ? 'executed' : 'not-executed';
      const queue = outcomeQueues.get(id);
      if (queue) {
        queue.push(outcome);
      } else {
        outcomeQueues.set(id, [outcome]);
      }
    }
  }

  // Cursors track how many results for each ID have already been consumed.
  const cursors = new Map<string, number>();

  // Second pass: collect assistant tool calls with their resolved outcome, consuming from each
  // ID's queue in document order so a reused ID is matched call-by-call, not set-membership.
  const summaries: IToolSummary[] = [];
  for (let i = historyBefore; i < history.length; i++) {
    const msg = history[i];
    if (msg?.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls as Array<{
        id: string;
        function: { name: string; arguments: string };
      }>) {
        const queue = outcomeQueues.get(tc.id);
        const cursor = cursors.get(tc.id) ?? 0;
        const outcome: IToolSummary['outcome'] = queue?.[cursor];
        cursors.set(tc.id, cursor + 1);
        summaries.push({ name: tc.function.name, args: tc.function.arguments, outcome });
      }
    }
  }
  return summaries;
}

/**
 * Build an IExecutionResult from a completed response.
 */
export function buildResult(
  response: string,
  sessionHistory: TUniversalMessage[],
  interactiveHistory: IHistoryEntry[],
  historyBefore: number,
  contextState: IContextWindowState,
  promptFileReferences?: readonly IPromptFileReferenceRecord[],
  modelId?: string,
  providerCalls: readonly TProviderCallObservation[] = [],
): IExecutionResult {
  const toolSummaries = extractToolSummaries(sessionHistory, historyBefore);
  const usage = extractTurnUsage(contextState, providerCalls);
  return {
    response,
    history: interactiveHistory,
    toolSummaries,
    contextState,
    ...(usage && { usage }),
    ...(promptFileReferences && promptFileReferences.length > 0
      ? { promptFileReferences: [...promptFileReferences] }
      : {}),
  };
}

/**
 * Build an IExecutionResult for an interrupted (aborted) execution.
 * Collects any partial assistant text accumulated before the abort.
 */
export function buildInterruptedResult(
  sessionHistory: TUniversalMessage[],
  interactiveHistory: IHistoryEntry[],
  historyBefore: number,
  contextState: IContextWindowState,
  modelId?: string,
  providerCalls: readonly TProviderCallObservation[] = [],
): IExecutionResult {
  const toolSummaries = extractToolSummaries(sessionHistory, historyBefore);
  const parts: string[] = [];
  for (let i = historyBefore; i < sessionHistory.length; i++) {
    const msg = sessionHistory[i];
    if (msg?.role === 'assistant' && msg.content) parts.push(msg.content);
  }
  const usage = extractTurnUsage(contextState, providerCalls);
  return {
    response: parts.join('\n\n'),
    interrupted: true,
    history: interactiveHistory,
    toolSummaries,
    contextState,
    ...(usage && { usage }),
  };
}

/**
 * Build a per-operation span entry from the `agent-core` span-completion
 * event (`ISpanCompletionEventData`). This is the ONLY place the
 * event's joined `spanId + durationMs + op` becomes a record-side `IHistoryEntry<ISpanEntry>` — so
 * `agent-core` surfaces raw timing while `agent-framework` (which already depends on transport) owns
 * the record projection. No `agent-core → agent-interface/transport` edge; no `agent-plugin` edge.
 */
export function createSpanEntry(event: ISpanCompletionEventData): IHistoryEntry<ISpanEntry> {
  return {
    id: `span_${randomId()}`,
    timestamp: new Date(),
    category: 'event',
    type: 'span',
    data: {
      spanId: event.spanId,
      op: event.op,
      durationMs: event.durationMs,
    },
  };
}

/** A live span collector: buffers span entries seen on the bus until disposed. */
export interface ISpanCollector {
  readonly queueSummary: ILivePromptQueueSummary | undefined;
  /** The span entries observed since subscription, in emit order. */
  readonly entries: IHistoryEntry<ISpanEntry>[];
  /** The provider calls the session reported during the turn, in the order they arrived. */
  readonly providerCalls: TProviderCallObservation[];
  readonly toolBodies: IToolBodyTraceObservation[];
  readonly completions: (
    | { readonly kind: 'provider'; readonly observation: TProviderCallObservation }
    | { readonly kind: 'tool'; readonly observation: IToolBodyTraceObservation }
    | { readonly kind: 'permission'; readonly observation: IToolPermissionDecisionObservation }
  )[];
  readonly omittedCompletions: { tool: number; permission: number };
  /** Unsubscribe from the bus (idempotent). */
  dispose(): void;
}

export interface IToolBodyTraceObservation {
  /** Raw event value; live projection validates before export. */
  readonly toolCallId?: unknown;
  /** The body ID core minted; the body's span is derived from it. Absent means no span to export. */
  readonly toolBodyId?: string;
  /** Raw event value; live projection validates it, and it never reaches persisted history. */
  readonly toolName?: unknown;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly outcome: 'success' | 'failure' | 'interrupted';
}

export interface IToolPermissionDecisionObservation {
  /** Raw event value; live projection validates before export. */
  readonly toolCallId?: unknown;
  readonly decidedAt: string;
  readonly decision: 'allowed' | 'denied' | 'hook-blocked';
}

/**
 * Subscribe to a session's event bus and project each `SPAN_EVENTS.COMPLETED`
 * event into a record span entry (via {@link createSpanEntry}). The interactive turn drains the
 * collected entries onto `history` at the turn boundary — BEFORE the turn's usage observation —
 * so the read-model groups them under the owning turn. Tools publish raw (unbound) local event names,
 * so we match `SPAN_EVENTS.COMPLETED` directly.
 */
/** How far one of this collector's own tool calls got, as its permission and body events said. */
export type TToolCallObservedPhase = 'allowed' | 'denied' | 'hook-blocked' | 'body-completed';

export interface ISpanCollectorOptions {
  /**
   * Called synchronously for every permission and tool-body event carrying a string call ID,
   * before any validation or cap: it tells the turn which calls are its own. A throwing observer
   * never affects collection.
   */
  readonly onToolCallObserved?: (toolCallId: string, phase: TToolCallObservedPhase) => void;
  /** Called when a request of this turn moved to another model. */
  readonly onProviderFallback?: (notice: IModelFallbackNotice) => void;
  /** Subscribe to the provider calls the session reports; the returned function unsubscribes. */
  readonly observeProviderCalls?: (
    listener: (observation: TProviderCallObservation) => void,
  ) => () => void;
}

function observeToolCall(
  options: ISpanCollectorOptions,
  toolCallId: unknown,
  phase: unknown,
): void {
  if (typeof toolCallId !== 'string' || !options.onToolCallObserved) return;
  if (
    phase !== 'allowed' &&
    phase !== 'denied' &&
    phase !== 'hook-blocked' &&
    phase !== 'body-completed'
  )
    return;
  try {
    options.onToolCallObserved(toolCallId, phase);
  } catch {
    // An ownership observer must never change what the trace collects.
  }
}

export function collectSpanEntries(
  eventService: IEventService,
  options: ISpanCollectorOptions = {},
): ISpanCollector {
  const entries: IHistoryEntry<ISpanEntry>[] = [];
  const providerCalls: TProviderCallObservation[] = [];
  const toolBodies: IToolBodyTraceObservation[] = [];
  const completions: ISpanCollector['completions'] = [];
  const omittedCompletions = { tool: 0, permission: 0 };
  const queue = new LiveQueueSummary();
  const listener: TEventListener = (eventType, data) => {
    if (eventType === `tool.${TOOL_QUEUE_EVENTS.COMPLETED}`) {
      queue.observe(data);
      return;
    }
    if (eventType === PROVIDER_FALLBACK_EVENTS.SWITCHED) {
      const notice = readModelFallbackNotice(data);
      if (notice !== undefined) options.onProviderFallback?.(notice);
      return;
    }
    if (eventType === `tool.${TOOL_PERMISSION_EVENTS.DECIDED}`) {
      observeToolCall(options, data['executionId'], data['decision']);
      if (
        typeof data['decidedAt'] === 'string' &&
        (data['decision'] === 'allowed' ||
          data['decision'] === 'denied' ||
          data['decision'] === 'hook-blocked')
      ) {
        const observation: IToolPermissionDecisionObservation = {
          ...(data['executionId'] !== undefined ? { toolCallId: data['executionId'] } : {}),
          decidedAt: data['decidedAt'],
          decision: data['decision'],
        };
        completions.push({ kind: 'permission', observation });
      } else {
        omittedCompletions.permission += 1;
      }
      return;
    }
    if (eventType === `tool.${TOOL_BODY_EVENTS.COMPLETED}`) {
      observeToolCall(options, data['executionId'], 'body-completed');
      if (
        typeof data['startedAt'] === 'string' &&
        typeof data['endedAt'] === 'string' &&
        (data['outcome'] === 'success' ||
          data['outcome'] === 'failure' ||
          data['outcome'] === 'interrupted')
      ) {
        const observation: IToolBodyTraceObservation = {
          ...(data['executionId'] !== undefined ? { toolCallId: data['executionId'] } : {}),
          ...(typeof data['toolBodyId'] === 'string' ? { toolBodyId: data['toolBodyId'] } : {}),
          ...(data['toolName'] !== undefined ? { toolName: data['toolName'] } : {}),
          startedAt: data['startedAt'],
          endedAt: data['endedAt'],
          outcome: data['outcome'],
        };
        toolBodies.push(observation);
        completions.push({ kind: 'tool', observation });
      } else {
        omittedCompletions.tool += 1;
      }
      return;
    }
    if (eventType !== SPAN_EVENTS.COMPLETED) return;
    entries.push(createSpanEntry(data as ISpanCompletionEventData));
  };
  eventService.subscribe(listener);
  const unobserveProviderCalls = options.observeProviderCalls?.((observation) => {
    providerCalls.push(observation);
    completions.push({ kind: 'provider', observation });
  });
  return {
    get queueSummary() {
      return queue.finish();
    },
    entries,
    providerCalls,
    toolBodies,
    completions,
    omittedCompletions,
    dispose: () => {
      eventService.unsubscribe(listener);
      unobserveProviderCalls?.();
    },
  };
}

/**
 * The turn's usage as its provider calls reported it: tokens and cost fold from the observations,
 * keyed by call ID. The turn is `exact` when every counted call had complete usage. Its cost is the
 * fold of its calls' costs: the sum of the priced calls, with how many calls could not be priced.
 */
function extractTurnUsage(
  contextState: IContextWindowState,
  providerCalls: readonly TProviderCallObservation[],
): IUsageSnapshot | undefined {
  const totals = foldCalls(providerCalls);
  if (totals.calls === totals.usageUnknown) return undefined;
  return {
    kind: totals.usageUnknown === 0 ? 'exact' : 'estimated',
    scope: 'turn',
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    totalTokens: totals.totalTokens,
    contextUsedTokens: contextState.usedTokens,
    ...(contextState.maxTokens !== undefined &&
      contextState.usedPercentage !== undefined && {
        contextMaxTokens: contextState.maxTokens,
        contextUsedPercentage: contextState.usedPercentage,
      }),
    cost: totals.cost,
  };
}

/** No-op terminal implementation used during async initialization. */
export const NOOP_TERMINAL = {
  write: (): void => {},
  writeLine: (): void => {},
  writeMarkdown: (): void => {},
  writeError: (): void => {},
  prompt: (): Promise<string> => Promise.resolve(''),
  select: (): Promise<number> => Promise.resolve(0),
  spinner: () => ({ stop: () => {}, update: () => {} }),
};
