/**
 * @robota-sdk/agent-interface/analytics — usage and run-trace contracts.
 *
 * These declarations live in a file of their own, apart from `session/session-contracts.ts`, so the
 * usage and run-trace contracts are importable without the session surface.
 *
 * LAYER 0, with an EMPTY dependency set — every field below is a primitive or another declaration in
 * this file, so the package needs nothing, not even `agent-core`. Consumers compose it downward.
 */

/**
 * What a call, a turn or a report cost, as one value. An amount is an integer number of micro-USD
 * (millionths of a dollar); `billed` means the provider stated the charge, `estimated` that at
 * least one priced part came from a list price, `unknown` that nothing could be priced. `unpriced`
 * counts the parts whose cost was unknown and is absent when there were none, so a total that
 * left a part out says so. It mirrors the cost value of `agent-core`; the framework asserts the
 * two stay the same.
 */
export type TUsageCost = (
  { status: 'billed' | 'estimated'; amountMicroUsd: number } | { status: 'unknown' }
) & { unpriced?: number };

/**
 * The token counts one provider call stated, with how far they can be trusted: `complete` when the
 * prompt, completion and total counts are all stated and agree, `partial` with only the counts that
 * were valid, `absent` when the call stated none. It mirrors the usage value of `agent-core`.
 */
export type TUsageCallUsage =
  | {
      provenance: 'complete';
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      /** The part of `promptTokens` served from the provider's prompt cache. */
      cacheReadTokens?: number;
      /** The part of `promptTokens` written into the provider's prompt cache. */
      cacheWriteTokens?: number;
    }
  | {
      provenance: 'partial';
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  | { provenance: 'absent' };

/**
 * The execution unit a usage observation is attributed to, so session-log usage can be reported and
 * asserted per source. A turn's source is `main`, `subagent`, `background`, `command` or `skill`; a
 * call the session made beside its turns (a title, advice, a permission verdict, a compaction) is
 * `side` and is never a turn. A minimal contract-layer descriptor — the framework's
 * `IExecutionOrigin` lives a layer up and cannot be imported here; the two stay aligned by
 * `scope`/`id`.
 */
export interface IUsageSource {
  scope: 'main' | 'subagent' | 'background' | 'side' | 'command' | 'skill';
  /** Stable id of the source (the subagent / background-task id, a side call's purpose); omitted for the main thread. */
  id?: string;
  /** Human label for reports (e.g. the agent type or task title). */
  label?: string;
}

export interface IUsageSnapshot {
  kind: 'exact' | 'estimated';
  scope: 'turn';
  totalTokens: number;
  promptTokens?: number;
  completionTokens?: number;
  contextUsedTokens: number;
  /** Absent, together with `contextUsedPercentage`, when the session had no known window. */
  contextMaxTokens?: number;
  contextUsedPercentage?: number;
  /** What the unit cost, folded from its calls. */
  cost: TUsageCost;
}

/** The surface a turn was driven from. */
export type TUsageSurface = 'cli' | 'desktop-app' | 'browser' | 'remote' | 'attach' | 'unknown';

/**
 * One model's part of a turn that ran on more than one model, so tokens and cost stay with the
 * model that spent them instead of all going to one.
 */
export interface IUsageModelShare {
  providerId: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cost: TUsageCost;
}

/**
 * One persisted, content-free observation of a priced unit: a turn, a call the session made beside
 * its turns, or a child run. It is the only stored usage record.
 */
export interface IUsageObservation {
  usageObservationId: string;
  /** Present for a turn and for a unit that ran inside one. */
  turnId?: string;
  outcome: 'success' | 'failure' | 'interrupted';
  /** Actual prompt execution boundary, absent for failures before execution begins. */
  promptExecutionStartedAt?: string;
  /** First terminal callback, not the later context/wake/handle settlement. */
  promptExecutionEndedAt?: string;
  /** First terminal callback outcome; may differ from the final turn outcome after later failures. */
  promptExecutionOutcome?: IUsageObservation['outcome'];
  /** Fresh, content-free OpenTelemetry-compatible root identity for this prompt execution. */
  promptExecutionTraceId?: string;
  promptExecutionSpanId?: string;
  /** The model that answered; absent when the turn ran on more than one (see `modelShares`). */
  modelId?: string;
  providerId?: string;
  /** Per-model parts of a turn that ran on more than one model; absent otherwise. */
  modelShares?: readonly IUsageModelShare[];
  surface?: TUsageSurface;
  /** Who spent it; a turn of the main thread when absent. */
  source?: IUsageSource;
  usage?: IUsageSnapshot;
}

/** An explicitly linked, content-free provider round under one persisted prompt root. */
export interface IProviderCallTraceEntry {
  callId?: string;
  traceId: string;
  parentSpanId: string;
  spanId: string;
  startedAt: string;
  endedAt: string;
  outcome: 'success' | 'failure' | 'interrupted';
  round: number;
  disposition?: 'invoked' | 'cache-hit' | 'preflight-refused';
  providerId?: string;
  modelId?: string;
  /** Present on an invoked call: the counts the provider stated. */
  usage?: TUsageCallUsage;
  /** Present on an invoked call: what that one call cost. */
  cost?: TUsageCost;
  /**
   * Opaque ID the provider returned for this invoked call. On THIS entry it is live-projection
   * only — never written to the persisted `provider-call-trace` history entry. The adapter also
   * leaves it on the assistant message's own metadata, so it does reach session history and logs by
   * that separate route; among telemetry signals, only live traces and logs export it, never metrics.
   */
  providerRequestId?: string;
}

/** The awaited body of one permitted tool call under a persisted prompt root. */
export interface IToolBodyTraceEntry {
  /** Opaque ID of the actual permitted call in live projection; not written to history. */
  toolCallId?: string;
  /** Name of the tool that ran, in live projection only; not written to history. */
  toolName?: string;
  traceId: string;
  parentSpanId: string;
  spanId: string;
  startedAt: string;
  endedAt: string;
  outcome: 'success' | 'failure' | 'interrupted';
}

/** Live-only decision reached for one tool call before any body runs; never written to history. */
export interface IToolPermissionDecisionEntry {
  /** Opaque ID of the tool call; the same value a permitted body's live entry carries. */
  toolCallId?: string;
  traceId: string;
  parentSpanId: string;
  decidedAt: string;
  decision: 'allowed' | 'denied' | 'hook-blocked';
}

/** Valid observed interval totals; invalid evidence never becomes a measured duration. */
export interface ILivePromptDurationTotal {
  readonly durationMs: number;
  readonly samples: number;
  readonly invalid: number;
}

/** Scheduler submission to selection for admission or refusal, excluding the admission itself. */
export interface ILivePromptQueueSummary extends ILivePromptDurationTotal {
  readonly admissionStarted: number;
  readonly notDispatched: number;
}

/** Valid interval sums can overlap; they are not the prompt's wall time. */
export interface ILivePromptTimingTotals {
  readonly provider: ILivePromptDurationTotal;
  readonly tool: ILivePromptDurationTotal;
  readonly queue?: ILivePromptQueueSummary;
}

/** One bounded, content-free live prompt execution; not a final turn result or delivery receipt. */
export interface ILivePromptTraceBatch {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly turnId: string;
  readonly root: {
    readonly traceId: string;
    readonly spanId: string;
    readonly startedAt: string;
    readonly endedAt: string;
    readonly outcome: 'success' | 'failure' | 'interrupted';
  };
  /** Valid duration aggregates include children omitted solely by the detail bound. */
  readonly timingTotals?: ILivePromptTimingTotals;
  /** Callback order, not an inferred causal sequence. Retry joins are unavailable. */
  readonly children: readonly (
    | { readonly kind: 'provider'; readonly trace: IProviderCallTraceEntry }
    | { readonly kind: 'tool'; readonly trace: IToolBodyTraceEntry }
    | { readonly kind: 'permission'; readonly decision: IToolPermissionDecisionEntry }
  )[];
  /** Invalid or over-limit children are never silently represented as a complete trace. */
  readonly omittedChildren: {
    readonly provider: number;
    readonly tool: number;
    readonly permission: number;
  };
}

export interface IPersonalUsageRequest {
  period: '7d' | '30d';
  /** IANA timezone used to assign observations to local calendar days. */
  timezone: string;
}

export interface IPersonalUsageTotals {
  sessions: number;
  turns: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** What the aggregate cost; `unpriced` counts the calls, and stored records without a valid cost, that could not be priced. */
  cost: TUsageCost;
}

export interface IPersonalUsageDimension extends Omit<IPersonalUsageTotals, 'sessions'> {
  key: string;
  label: string;
  /** Stable ids of persisted sessions that contributed to this aggregate. */
  sessionIds: string[];
}

export interface IPersonalUsageActivity {
  key: string;
  label: string;
  kind: 'tool' | 'skill' | 'plugin';
  count: number;
}

export interface IPersonalUsageDay {
  date: string;
  partial: boolean;
  totals: IPersonalUsageTotals;
  /** Stable ids of persisted sessions that contributed usage or activity on this local day. */
  sessionIds: string[];
}

export interface IPersonalUsageCoverage {
  validSessions: number;
  corruptSessions: number;
  unsupportedSessions: number;
  /**
   * Saved sessions that are sealed and could not be opened, so nothing in them is counted: those
   * sealed with keys that are locked now, and those sealed with keys this process does not have at
   * all. Absent when there are none.
   */
  lockedSessions?: number;
  duplicateObservations: number;
  /** Stored usage entries that could not be read, so nothing in them is counted. */
  invalidObservations: number;
  unknownModelObservations: number;
  unknownProviderObservations: number;
  unknownSurfaceObservations: number;
  corruptSessionIds: string[];
  unsupportedSessionIds: string[];
}

/**
 * stable cross-session report consumed by CLI and GUI. Every field is content-free:
 * no prompt text, no directory name, nothing a person typed. A GUI names a session for its own dashboard
 * from data it already holds locally (its session directory listing), falling back to this report's
 * `sessionFirstSeen` timestamp — never to prompt or path content carried over the wire.
 */
export interface IPersonalUsageReport {
  schemaVersion: 1;
  generatedAt: string;
  period: IPersonalUsageRequest['period'];
  timezone: string;
  interval: { startDate: string; endDate: string };
  totals: IPersonalUsageTotals;
  daily: IPersonalUsageDay[];
  byModel: IPersonalUsageDimension[];
  byProvider: IPersonalUsageDimension[];
  bySurface: IPersonalUsageDimension[];
  bySource: IPersonalUsageDimension[];
  byActivity: IPersonalUsageActivity[];
  sessionIds: string[];
  coverage: IPersonalUsageCoverage;
  /**
   * Keyed by session id, for every session in `sessionIds`: the ISO timestamp of its earliest
   * observation or activity in this report. A timestamp, not content — it lets a GUI show "Session
   * from <date>" for a session outside its own local listing instead of a raw id or "Untitled session".
   */
  sessionFirstSeen?: Record<string, string>;
}

/**
 * A per-operation span entry recorded on the session timeline. Carried as the `data` of
 * an `IHistoryEntry<ISpanEntry>` on `IInteractiveSessionRecord.history`. It is the record-side projection
 * of the `agent-core` span-completion event (`ISpanCompletionEventData`): the framework builds it from
 * the event (mirroring the usage observation), so `agent-core` never depends on this transport type.
 * Joinable to its turn via the enclosing entry's position in `history`.
 */
export interface ISpanEntry {
  /** The span id (equals the source event's `spanId`; correlatable across the trace). */
  spanId: string;
  /** The operation name (e.g. the tool name). */
  op: string;
  /** Measured wall-clock duration of the operation, in milliseconds. */
  durationMs: number;
}

/**
 * The trace/cost read-model that crosses the sidecar boundary. It is a
 * BOUNDARY CONTRACT, so it is owned here. The `agent-session-analytics` producer depends on this
 * package; the `agent-transport` carrier depends on this package and `agent-interface/transport`.
 * `summarizeUsageBySource` assembles it; a `TServerMessage` variant carries it to the TUI/GUI.
 */
export interface IUsageSourceTotals {
  /** Stable grouping key (`<scope>:<id>`). */
  key: string;
  source: IUsageSource;
  label: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** How many usage observations were attributed to this source. */
  turns: number;
  /** Share of the session's total tokens, 0–100 (rounded to 1 decimal). */
  percentage: number;
  /** What this source cost, folded from its observations. */
  cost: TUsageCost;
}

/** One per-operation span on the run timeline (record-side projection of a span event). */
export interface IRunTraceSpan {
  spanId: string;
  op: string;
  durationMs: number;
}

/** One turn on the run timeline, with its sub-turn spans grouped underneath. */
export interface IRunTraceTurn {
  /** 0-based position of this turn among the session's turn observations. */
  turnIndex: number;
  /** The source that owns this turn (main thread when unattributed). */
  source: IUsageSource;
  label: string;
  /** Spans that ran during this turn, in timeline order. */
  spans: IRunTraceSpan[];
  /** Sum of the turn's span durations, in milliseconds. */
  totalDurationMs: number;
}

export interface IUsageBySourceReport {
  sessionId: string;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  /** What the session cost across all its turns. */
  cost: TUsageCost;
  /** Per-source totals, sorted by `totalTokens` descending. */
  bySource: IUsageSourceTotals[];
  /** The single biggest token consumer, if any usage was recorded. */
  topConsumer?: IUsageSourceTotals;
  /** The span timeline — one entry per turn, sub-turn spans grouped under their owning turn. */
  timeline: IRunTraceTurn[];
}
