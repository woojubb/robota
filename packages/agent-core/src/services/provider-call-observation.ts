import { isMicroUsdAmount, readCallUsage } from '../context/call-cost';

import type {
  TProviderCallObservation,
  TProviderCallSource,
} from '../interfaces/provider-call-observation';
import type {
  TProviderCallCost,
  TProviderCallUsage,
  TProviderCostUnknownReason,
} from '../interfaces/provider-settlement';

/** What a call ended as, the way the run's event stream reports it. */
type TCallOutcome = 'success' | 'failure' | 'interrupted';

interface ICallIdentityInput {
  readonly callId: string;
  readonly executionId?: string;
  readonly conversationId?: string;
}

/** What the builder needs to describe one attempted call; see {@link buildProviderCallObservation}. */
export interface IProviderCallObservationInput extends ICallIdentityInput {
  readonly source: TProviderCallSource;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly outcome: TCallOutcome;
  readonly disposition: 'invoked' | 'cache-hit' | 'preflight-refused';
  /** The route the call went to; named for an invoked call. */
  readonly providerId?: string;
  readonly modelId?: string;
  /** What core read from the adapter's statement; absent when the adapter stated nothing. */
  readonly usage?: TProviderCallUsage;
  /** The call's final cost; a call that stated none, or whose reply was never journaled, has none to state. */
  readonly cost?: TProviderCallCost;
  readonly requestId?: string;
}

const unknown = (reason: TProviderCostUnknownReason): TProviderCallCost => ({
  status: 'unknown',
  reason,
});

/**
 * The observation of one attempted provider call whose cost is final: its source and interval, how
 * it ended, and, for a call that reached the provider, the usage and cost its adapter stated. A
 * call with no stated usage has absent usage; one with no stated cost, or whose reply was never
 * journaled, has an unknown cost that was not reported. A call that failed after its reply was
 * journaled carries the same final cost as its charge record.
 */
export function buildProviderCallObservation(
  input: IProviderCallObservationInput,
): TProviderCallObservation {
  const timed = {
    kind: 'call' as const,
    callId: input.callId,
    ...(input.executionId !== undefined && { executionId: input.executionId }),
    ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
    source: input.source,
    startedAt: new Date(input.startedAtMs).toISOString(),
    endedAt: new Date(Math.max(input.endedAtMs, input.startedAtMs)).toISOString(),
    outcome: input.outcome,
  };
  if (input.disposition !== 'invoked' || input.providerId === undefined) {
    return {
      ...timed,
      disposition: input.disposition === 'cache-hit' ? 'cache-hit' : 'preflight-refused',
    };
  }
  return {
    ...timed,
    disposition: 'invoked',
    providerId: input.providerId,
    ...(input.modelId !== undefined && { modelId: input.modelId }),
    ...(input.requestId !== undefined && { requestId: input.requestId }),
    usage: input.usage ?? { provenance: 'absent' },
    cost: input.cost ?? unknown('not-reported'),
  };
}

/**
 * The observation of one native request a managed provider reported. The provider and model are the
 * configured selection the committed reply names; the host measured no interval and the provider
 * states no cost.
 */
export function buildManagedRequestObservation(input: {
  readonly executionId: string;
  readonly conversationId?: string;
  readonly frameId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly usage: unknown;
}): TProviderCallObservation {
  return {
    kind: 'managed-request',
    callId: `${input.executionId}:${input.frameId}`,
    executionId: input.executionId,
    ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
    frameId: input.frameId,
    providerId: input.providerId,
    modelId: input.modelId,
    usage: readCallUsage(input.usage),
    cost: unknown('not-reported'),
  };
}

const MAX_NAME = 128;
const MAX_ID = 512;
const UNKNOWN_REASONS: ReadonlySet<string> = new Set<TProviderCostUnknownReason>([
  'not-reported',
  'usage-incomplete',
  'no-rate',
  'unit-unpriced',
  'unverified-endpoint',
  'charge-unavailable',
]);

const field = (data: Readonly<Record<string, unknown>>, key: string): unknown => data[key];

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return undefined;
  for (const char of value)
    if (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) return undefined;
  return value;
}

/** A provider or model ID as persistence accepts it: 1 to 128 characters, none a control character. */
const nameOf = (value: unknown): string | undefined => text(value, MAX_NAME);
const idOf = (value: unknown): string | undefined => text(value, MAX_ID);

function instant(value: unknown): string | undefined {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

function readOutcome(value: unknown): TCallOutcome | undefined {
  return value === 'success' || value === 'failure' || value === 'interrupted' ? value : undefined;
}

function readSource(value: unknown): TProviderCallSource | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const kind = field(value as Record<string, unknown>, 'kind');
  if (kind === 'side') {
    const purpose = nameOf(field(value as Record<string, unknown>, 'purpose'));
    return purpose === undefined ? undefined : { kind, purpose };
  }
  const round = field(value as Record<string, unknown>, 'round');
  return (kind === 'round' || kind === 'summary') &&
    typeof round === 'number' &&
    Number.isSafeInteger(round) &&
    round > 0
    ? { kind, round }
    : undefined;
}

function readUsage(value: unknown): TProviderCallUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const provenance = field(value as Record<string, unknown>, 'provenance');
  if (provenance === 'absent') return { provenance };
  const counted = readCallUsage(value);
  if (provenance === 'complete') return counted.provenance === 'complete' ? counted : undefined;
  if (provenance !== 'partial') return undefined;
  return counted.provenance === 'complete'
    ? { provenance: 'partial' }
    : counted.provenance === 'partial'
      ? counted
      : { provenance: 'partial' };
}

/** A cost from untrusted data, or undefined when it is not a well-formed cost. */
export function readStatedCost(value: unknown): TProviderCallCost | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const status = field(value as Record<string, unknown>, 'status');
  if (status === 'unknown') {
    const reason = field(value as Record<string, unknown>, 'reason');
    return typeof reason === 'string' && UNKNOWN_REASONS.has(reason)
      ? { status, reason: reason as TProviderCostUnknownReason }
      : undefined;
  }
  const amountMicroUsd = field(value as Record<string, unknown>, 'amountMicroUsd');
  return (status === 'billed' || status === 'estimated') && isMicroUsdAmount(amountMicroUsd)
    ? { status, amountMicroUsd }
    : undefined;
}

/**
 * The observation a `provider_call_completed` event carries, or undefined when the payload is
 * malformed. The value is rebuilt from validated fields only, so what crosses the event hop untyped
 * is exactly what is returned. Nothing is assumed about how call IDs are minted.
 */
export function readProviderCallObservation(
  data: Readonly<Record<string, unknown>>,
): TProviderCallObservation | undefined {
  const callId = idOf(field(data, 'callId'));
  if (callId === undefined) return undefined;
  const executionId = idOf(field(data, 'executionId'));
  const conversationId = idOf(field(data, 'conversationId'));
  const identity = {
    callId,
    ...(executionId !== undefined && { executionId }),
    ...(conversationId !== undefined && { conversationId }),
  };
  const providerId = nameOf(field(data, 'providerId'));
  const modelId = nameOf(field(data, 'modelId'));
  const usage = readUsage(field(data, 'usage'));
  const cost = readStatedCost(field(data, 'cost'));

  if (field(data, 'kind') === 'managed-request') {
    const frameId = idOf(field(data, 'frameId'));
    if (frameId === undefined || providerId === undefined || modelId === undefined)
      return undefined;
    if (usage === undefined || cost === undefined) return undefined;
    return { kind: 'managed-request', ...identity, frameId, providerId, modelId, usage, cost };
  }
  if (field(data, 'kind') !== 'call') return undefined;

  const source = readSource(field(data, 'source'));
  const startedAt = instant(field(data, 'startedAt'));
  const endedAt = instant(field(data, 'endedAt'));
  const outcome = readOutcome(field(data, 'outcome'));
  if (source === undefined || startedAt === undefined || endedAt === undefined) return undefined;
  if (outcome === undefined) return undefined;
  const timed = { kind: 'call' as const, ...identity, source, startedAt, endedAt, outcome };

  const disposition = field(data, 'disposition');
  if (disposition === 'cache-hit' || disposition === 'preflight-refused') {
    return { ...timed, disposition };
  }
  if (disposition !== 'invoked' || providerId === undefined) return undefined;
  if (usage === undefined || cost === undefined) return undefined;
  const requestId = idOf(field(data, 'requestId'));
  return {
    ...timed,
    disposition,
    providerId,
    ...(modelId !== undefined && { modelId }),
    ...(requestId !== undefined && { requestId }),
    usage,
    cost,
  };
}
