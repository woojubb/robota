import type {
  ILivePromptContentBatch,
  ILivePromptContentPolicy,
  ILivePromptTraceBatch,
  IProviderCallTraceEntry,
  IToolBodyTraceEntry,
  IToolPermissionDecisionEntry,
  ILivePromptQueueSummary,
} from '@robota-sdk/agent-interface/analytics';
import { utf8ByteLength } from '@robota-sdk/agent-core';
import { isSafeSessionId } from '@robota-sdk/agent-session';

import type { TSubprocessTraceClass } from '@robota-sdk/agent-core';

const MAX_CHILDREN = 256;
const ID = /^[A-Za-z0-9_-]{1,128}$/u;
const TRACE_ID = /^(?!0{32}$)[0-9a-f]{32}$/u;
const SPAN_ID = /^(?!0{16}$)[0-9a-f]{16}$/u;
const LABEL = /^[A-Za-z0-9._:/-]+$/u;

export interface ILivePromptTracePort {
  /** Synchronously enqueue only. The framework never waits for transport or delivery. */
  enqueue(batch: ILivePromptTraceBatch): void;
  /** A content-free diagnostic; failure of this callback is also isolated. */
  onFailure?(code: 'projection-failed' | 'enqueue-failed'): void;
  /**
   * Host-resolved trust for W3C trace context. Present only when the host exports traces and the
   * operator listed exact origins, subprocess classes, or both; a prompt's provider calls then carry
   * that prompt's trace to those origins, and its shell and command-hook children receive it in
   * their environment. Subagent, worker and background runs never inherit it.
   */
  readonly traceContextPropagation?: {
    readonly allowedOrigins: readonly string[];
    readonly subprocesses?: readonly TSubprocessTraceClass[];
  };
  /**
   * A content-free, human-readable diagnostic the host surfaces (the CLI writes it to stderr). The
   * framework never writes to the process streams itself.
   */
  onDiagnostic?(message: string): void;
  /**
   * Opt-in prompt/response content, a separate channel from `enqueue`. Only when present does the
   * framework copy any text, and then only for the owner-typed turns prompt history records; the
   * host redacts before export. Failures are reported through `onFailure` like the trace's.
   */
  readonly content?: {
    readonly policy: ILivePromptContentPolicy;
    /** Synchronously enqueue only, like `enqueue`. */
    enqueue(batch: ILivePromptContentBatch): void;
  };
}

const reportedUnavailableProviders = new Set<string>();

/**
 * Once per process per provider ID: propagation was configured, but this provider cannot carry the
 * header, so its calls reach the vendor without it. Names the provider only — never an origin, URL
 * or trace identifier.
 */
export function reportTraceContextUnavailable(port: ILivePromptTracePort, providerId: string): void {
  // Narrower than a span label: no `:` or `/`, so a provider ID can never smuggle a URL in.
  const id = /^[A-Za-z0-9._-]{1,64}$/u.test(providerId) ? providerId : 'unknown';
  if (reportedUnavailableProviders.has(id)) return;
  reportedUnavailableProviders.add(id);
  try {
    void Promise.resolve(
      port.onDiagnostic?.(`ConversationAgent telemetry: provider ${id} cannot propagate trace context; its requests are sent without traceparent.`),
    ).catch(() => undefined);
  } catch {
    // Diagnostics are isolated from the turn.
  }
}

function canonicalTime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && milliseconds >= 0 &&
    BigInt(milliseconds) * 1_000_000n <= (1n << 64n) - 1n &&
    new Date(milliseconds).toISOString() === value;
}

function validInterval(startedAt: unknown, endedAt: unknown): startedAt is string {
  return canonicalTime(startedAt) && canonicalTime(endedAt) &&
    Date.parse(endedAt) >= Date.parse(startedAt);
}

function safeLabel(value: unknown): string | undefined {
  return typeof value === 'string' && utf8ByteLength(value) <= 128 &&
    LABEL.test(value) ? value : undefined;
}

function safeTokens(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function projectProvider(trace: IProviderCallTraceEntry): IProviderCallTraceEntry | undefined {
  if (!TRACE_ID.test(trace.traceId) || !SPAN_ID.test(trace.parentSpanId) ||
    !SPAN_ID.test(trace.spanId) || !validInterval(trace.startedAt, trace.endedAt) ||
    !Number.isSafeInteger(trace.round) || trace.round < 1 ||
    (trace.outcome !== 'success' && trace.outcome !== 'failure' && trace.outcome !== 'interrupted')) return undefined;
  const { promptTokens, completionTokens, totalTokens, billedCostUsd, estimatedCostUsd } = trace;
  const complete = trace.usageProvenance === 'complete' &&
    safeTokens(promptTokens) && safeTokens(completionTokens) &&
    safeTokens(totalTokens) && promptTokens + completionTokens === totalTokens;
  // Cache reads and writes are subsets of the prompt: each a safe count, together within it.
  const cacheFits = complete &&
    (trace.cacheReadTokens === undefined || safeTokens(trace.cacheReadTokens)) &&
    (trace.cacheWriteTokens === undefined || safeTokens(trace.cacheWriteTokens)) &&
    (trace.cacheReadTokens ?? 0) + (trace.cacheWriteTokens ?? 0) <= (trace.promptTokens as number);
  const usageProvenance = trace.usageProvenance === 'complete' && !complete
    ? 'partial' : trace.usageProvenance;
  const providerId = safeLabel(trace.providerId);
  const modelId = safeLabel(trace.modelId);
  const callId = typeof trace.callId === 'string' && ID.test(trace.callId) ? trace.callId : undefined;
  // A provider-returned request ID is only ever attested for an invoked call. An unsafe value or one
  // arriving on a non-invoked disposition is dropped like any other unsafe label (`providerId`,
  // `modelId`) — a gateway ID outside the opaque-ID shape must not withhold usage/cost for the whole
  // child, unlike the tool-call-ID rule this otherwise mirrors.
  const invoked = trace.disposition === 'invoked';
  const providerRequestId = invoked &&
    typeof trace.providerRequestId === 'string' && ID.test(trace.providerRequestId)
    ? trace.providerRequestId : undefined;
  return {
    traceId: trace.traceId,
    parentSpanId: trace.parentSpanId,
    spanId: trace.spanId,
    startedAt: trace.startedAt,
    endedAt: trace.endedAt,
    outcome: trace.outcome,
    round: trace.round,
    ...(callId !== undefined ? { callId } : {}),
    ...(trace.disposition === 'invoked' || trace.disposition === 'cache-hit' ||
      trace.disposition === 'preflight-refused' ? { disposition: trace.disposition } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
    ...(modelId !== undefined ? { modelId } : {}),
    ...(usageProvenance === 'complete' || usageProvenance === 'partial' || usageProvenance === 'absent'
      ? { usageProvenance } : {}),
    ...(complete ? {
      promptTokens,
      completionTokens,
      totalTokens,
      ...(invoked &&
        typeof billedCostUsd === 'number' && Number.isFinite(billedCostUsd) && billedCostUsd >= 0 &&
        { billedCostUsd }),
      // A malformed recorded estimate is explicitly unknown to prevent a fresh price guess.
      ...(invoked && estimatedCostUsd !== undefined && {
        estimatedCostUsd:
          typeof estimatedCostUsd === 'number' && Number.isFinite(estimatedCostUsd) && estimatedCostUsd >= 0
            ? estimatedCostUsd
            : null,
      }),
    } : {}),
    ...(cacheFits && trace.cacheReadTokens !== undefined ? { cacheReadTokens: trace.cacheReadTokens } : {}),
    ...(cacheFits && trace.cacheWriteTokens !== undefined ? { cacheWriteTokens: trace.cacheWriteTokens } : {}),
    ...(providerRequestId !== undefined ? { providerRequestId } : {}),
  };
}

function projectTool(trace: IToolBodyTraceEntry): IToolBodyTraceEntry | undefined {
  if (!TRACE_ID.test(trace.traceId) || !SPAN_ID.test(trace.parentSpanId) ||
    !SPAN_ID.test(trace.spanId) || !validInterval(trace.startedAt, trace.endedAt) ||
    (trace.toolCallId !== undefined && (typeof trace.toolCallId !== 'string' || !ID.test(trace.toolCallId))) ||
    (trace.outcome !== 'success' && trace.outcome !== 'failure' && trace.outcome !== 'interrupted')) return undefined;
  // An unsafe tool name is dropped like an unsafe provider or model label; it never drops the child.
  const toolName = safeLabel(trace.toolName);
  return {
    ...(trace.toolCallId !== undefined ? { toolCallId: trace.toolCallId } : {}),
    ...(toolName !== undefined ? { toolName } : {}),
    traceId: trace.traceId,
    parentSpanId: trace.parentSpanId,
    spanId: trace.spanId,
    startedAt: trace.startedAt,
    endedAt: trace.endedAt,
    outcome: trace.outcome,
  };
}

function projectPermission(value: IToolPermissionDecisionEntry): IToolPermissionDecisionEntry | undefined {
  if (!TRACE_ID.test(value.traceId) || !SPAN_ID.test(value.parentSpanId) ||
    !canonicalTime(value.decidedAt) ||
    (value.toolCallId !== undefined && (typeof value.toolCallId !== 'string' || !ID.test(value.toolCallId))) ||
    (value.decision !== 'allowed' && value.decision !== 'denied' && value.decision !== 'hook-blocked')) return undefined;
  return {
    ...(value.toolCallId !== undefined ? { toolCallId: value.toolCallId } : {}),
    traceId: value.traceId,
    parentSpanId: value.parentSpanId,
    decidedAt: value.decidedAt,
    decision: value.decision,
  };
}

/** Maintains the actual callback order while bounding the host-visible projection. */
export class LivePromptTraceAccumulator {
  private readonly children: ILivePromptTraceBatch['children'][number][] = [];
  private omittedProvider = 0;
  private omittedTool = 0;
  private omittedPermission = 0;
  private readonly providerTotal = { durationMs: 0, samples: 0, invalid: 0 };
  private readonly toolTotal = { durationMs: 0, samples: 0, invalid: 0 };
  private queueSummary?: ILivePromptQueueSummary;

  setQueueSummary(summary: ILivePromptQueueSummary | undefined): void {
    if (summary !== undefined) this.queueSummary = {
      durationMs: summary.durationMs, samples: summary.samples, invalid: summary.invalid,
      admissionStarted: summary.admissionStarted, notDispatched: summary.notDispatched,
    };
  }

  addProvider(value: IProviderCallTraceEntry): void {
    const trace = projectProvider(value);
    this.addDuration(this.providerTotal, trace);
    if (!trace || this.children.length >= MAX_CHILDREN) this.omittedProvider += 1;
    else this.children.push({ kind: 'provider', trace });
  }

  /** True when the child was kept, so its span is one the exported trace has. */
  addTool(value: IToolBodyTraceEntry): boolean {
    const trace = projectTool(value);
    this.addDuration(this.toolTotal, trace);
    if (!trace || this.children.length >= MAX_CHILDREN) {
      this.omittedTool += 1;
      return false;
    }
    this.children.push({ kind: 'tool', trace });
    return true;
  }

  addPermission(value: IToolPermissionDecisionEntry): void {
    const decision = projectPermission(value);
    if (!decision || this.children.length >= MAX_CHILDREN) this.omittedPermission += 1;
    else this.children.push({ kind: 'permission', decision });
  }

  omit(counts: { readonly provider: number; readonly tool: number; readonly permission?: number }): void {
    this.omittedProvider += counts.provider;
    this.omittedTool += counts.tool;
    this.omittedPermission += counts.permission ?? 0;
    this.providerTotal.invalid += counts.provider;
    this.toolTotal.invalid += counts.tool;
  }

  private addDuration(total: { durationMs: number; samples: number; invalid: number },
    trace: { startedAt: string; endedAt: string } | undefined): void {
    const duration = trace ? Date.parse(trace.endedAt) - Date.parse(trace.startedAt) : NaN;
    if (!Number.isSafeInteger(duration) || duration < 0 || !Number.isSafeInteger(total.durationMs + duration)) {
      total.invalid++;
      return;
    }
    total.durationMs += duration;
    total.samples++;
  }

  finish(input: {
    sessionId: string;
    turnId: string;
    root: ILivePromptTraceBatch['root'];
  }): ILivePromptTraceBatch {
    if (!isSafeSessionId(input.sessionId) || !ID.test(input.turnId) ||
      !TRACE_ID.test(input.root.traceId) || !SPAN_ID.test(input.root.spanId) ||
      !validInterval(input.root.startedAt, input.root.endedAt) ||
      (input.root.outcome !== 'success' && input.root.outcome !== 'failure' &&
        input.root.outcome !== 'interrupted')) throw new Error('Invalid live prompt trace root.');
    return {
      schemaVersion: 1,
      sessionId: input.sessionId,
      turnId: input.turnId,
      root: { ...input.root },
      timingTotals: { provider: { ...this.providerTotal }, tool: { ...this.toolTotal },
        ...(this.queueSummary !== undefined ? { queue: { ...this.queueSummary } } : {}) },
      children: [...this.children],
      omittedChildren: {
        provider: this.omittedProvider,
        tool: this.omittedTool,
        permission: this.omittedPermission,
      },
    };
  }
}

function reportFailure(port: ILivePromptTracePort, code: 'projection-failed' | 'enqueue-failed'): void {
  try {
    void Promise.resolve(port.onFailure?.(code)).catch(() => undefined);
  } catch {
    // A diagnostic adapter must never alter turn settlement.
  }
}

export function enqueueLivePromptTrace(port: ILivePromptTracePort, batch: ILivePromptTraceBatch): void {
  try {
    // Even a function typed `void` may return a rejecting thenable at runtime.
    void Promise.resolve(port.enqueue(batch)).catch(() => reportFailure(port, 'enqueue-failed'));
  } catch {
    reportFailure(port, 'enqueue-failed');
  }
}

export function reportLivePromptTraceProjectionFailure(port: ILivePromptTracePort): void {
  reportFailure(port, 'projection-failed');
}
