/**
 * Source-attributed token-usage analysis over a session record.
 *
 * The session history records one `usage-observation` entry per priced unit: a turn, a call made
 * beside the turns, a child run. This reducer aggregates those observations into a per-source
 * breakdown — answering "which part of the session burned the most tokens?" — so it can be reported
 * to the user and asserted by the testing framework (budget gates). Pure: no I/O, no process
 * concerns.
 */

import { sumCosts } from './usage-cost.js';
import { decodeUsageObservation, isTurnObservation } from './usage-decode.js';

import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type {
  ISpanEntry,
  IUsageSource,
  TUsageCost,
  IUsageSourceTotals,
  IRunTraceSpan,
  IRunTraceTurn,
  IUsageBySourceReport,
} from '@robota-sdk/agent-interface/analytics';
import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

// The trace/cost read-model is a boundary contract owned by `agent-interface/analytics`
// (it crosses the sidecar boundary via a TServerMessage carrier). Re-exported here for consumers that
// import it alongside the reducer that produces it.
export type {
  IUsageSourceTotals,
  IRunTraceSpan,
  IRunTraceTurn,
  IUsageBySourceReport,
} from '@robota-sdk/agent-interface/analytics';

/** The `type` of the usage history entry (agent-framework `createUsageObservationEntry`). */
const USAGE_OBSERVATION_ENTRY_TYPE = 'usage-observation';

/** The `type` of the per-operation span history entry (agent-framework `createSpanEntry`). */
const SPAN_ENTRY_TYPE = 'span';

/** SSOT-derived projection the usage reducer reads. */
export type TUsageAnalysisInput = Pick<IInteractiveSessionRecord, 'id' | 'history'>;

/** The main thread is the implicit source when an observation carries none. */
const MAIN_THREAD_SOURCE: IUsageSource = { scope: 'main', label: 'main thread' };

function sourceKey(source: IUsageSource): string {
  return `${source.scope}:${source.id ?? ''}`;
}

function sourceLabel(source: IUsageSource): string {
  return source.label ?? (source.id ? `${source.scope} ${source.id}` : source.scope);
}

function isSpanEntry(entry: IHistoryEntry): entry is IHistoryEntry<ISpanEntry> {
  if (entry.type !== SPAN_ENTRY_TYPE || typeof entry.data !== 'object' || entry.data === null) {
    return false;
  }
  const data = entry.data as Partial<ISpanEntry>;
  return (
    typeof data.spanId === 'string' &&
    typeof data.op === 'string' &&
    typeof data.durationMs === 'number'
  );
}

function roundPercentage(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 1000) / 10;
}

/**
 * Aggregate a session's usage observations into a per-source token+cost breakdown AND assemble the
 * per-operation span timeline.
 *
 * Token/cost: observations with no `source` are attributed to the main thread; sources are grouped
 * by `<scope>:<id>` and sorted by total tokens descending with the top consumer surfaced. An
 * observation is read through the one decoder, so a malformed cost is an unknown one and an entry
 * that does not decode adds nothing; a source's and the session's cost fold each observation's
 * cost, so the total carries how many calls, and stored units without a valid cost, were unpriced.
 *
 * Timeline: history is a chronological timeline where each turn ends with its observation, so the
 * `span` entries that appear before a given turn's observation are the sub-turn spans of THAT turn.
 * The reducer walks in order, buffering spans, and flushes the buffer as the turn's spans at each
 * turn observation — a call made beside the turns is not a boundary — grouping sub-turn spans under
 * their owning turn. Spans after the last turn (an in-progress turn) form a trailing timeline
 * entry. Pure: no I/O, stays within the declared `agent-core`, `agent-interface/analytics` and
 * `agent-interface/session` dependencies (NO `agent-plugin` read — enforcement lives elsewhere).
 */
export function summarizeUsageBySource(input: TUsageAnalysisInput): IUsageBySourceReport {
  const totalsByKey = new Map<string, IUsageSourceTotals>();
  let sessionPrompt = 0;
  let sessionCompletion = 0;
  let sessionTotal = 0;
  const sessionCosts: TUsageCost[] = [];
  const costsByKey = new Map<string, TUsageCost[]>();

  const timeline: IRunTraceTurn[] = [];
  let pendingSpans: IRunTraceSpan[] = [];

  const flushTurn = (source: IUsageSource): void => {
    if (pendingSpans.length === 0) return;
    timeline.push({
      turnIndex: timeline.length,
      source,
      label: sourceLabel(source),
      spans: pendingSpans,
      totalDurationMs: pendingSpans.reduce((sum, span) => sum + span.durationMs, 0),
    });
    pendingSpans = [];
  };

  for (const entry of input.history ?? []) {
    if (isSpanEntry(entry)) {
      const span = entry.data as ISpanEntry;
      pendingSpans.push({ spanId: span.spanId, op: span.op, durationMs: span.durationMs });
      continue;
    }
    if (entry.type !== USAGE_OBSERVATION_ENTRY_TYPE) continue;
    const observation = decodeUsageObservation(entry.data);
    if (observation === undefined) continue;
    const source = observation.source ?? MAIN_THREAD_SOURCE;
    // The turn's observation is the timeline boundary: the buffered spans belong to THIS turn.
    const settleTurn = (): void => {
      if (isTurnObservation(observation)) flushTurn(source);
    };
    const snapshot = observation.usage;
    if (snapshot === undefined) {
      settleTurn();
      continue;
    }
    const key = sourceKey(source);
    const prompt = snapshot.promptTokens ?? 0;
    const completion = snapshot.completionTokens ?? 0;
    const total = snapshot.totalTokens;

    sessionPrompt += prompt;
    sessionCompletion += completion;
    sessionTotal += total;
    sessionCosts.push(snapshot.cost);
    costsByKey.set(key, [...(costsByKey.get(key) ?? []), snapshot.cost]);

    const existing = totalsByKey.get(key);
    if (existing) {
      existing.promptTokens += prompt;
      existing.completionTokens += completion;
      existing.totalTokens += total;
      existing.turns += 1;
    } else {
      totalsByKey.set(key, {
        key,
        source,
        label: sourceLabel(source),
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: total,
        turns: 1,
        percentage: 0,
        cost: { status: 'unknown' },
      });
    }
    settleTurn();
  }

  // Spans of an in-progress turn (no usage summary yet) form a trailing timeline entry.
  flushTurn(MAIN_THREAD_SOURCE);

  const bySource = [...totalsByKey.values()]
    .map((totals) => ({
      ...totals,
      percentage: roundPercentage(totals.totalTokens, sessionTotal),
      cost: sumCosts(costsByKey.get(totals.key) ?? []),
    }))
    .sort((left, right) => right.totalTokens - left.totalTokens);

  return {
    sessionId: input.id,
    totalTokens: sessionTotal,
    promptTokens: sessionPrompt,
    completionTokens: sessionCompletion,
    cost: sumCosts(sessionCosts),
    bySource,
    ...(bySource[0] ? { topConsumer: bySource[0] } : {}),
    timeline,
  };
}
