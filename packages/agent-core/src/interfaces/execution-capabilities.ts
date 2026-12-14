import { AgentRuntimeError, type ProviderError } from '../utils/errors';
import type { IAIProvider } from './provider';
import { isManagedRunProvider } from './managed-provider';
import type { TExecutionProvider } from './managed-provider';

/**
 * What the session's provider lets the host do. Each fact is separate because each feature names
 * only what it needs. Plain data, so it crosses the wire inside a status snapshot unchanged.
 */
export interface IExecutionCapabilities {
  /** The session's provider answers single model requests the host sends: titles, classification, summaries, subagents, fallback, advisor, model-backed hooks. */
  readonly modelRequests: boolean;
  /** The host dispatches and shapes each model request of a turn: limits, sampling, effort, tool choice, response format, per-turn system context, hosted-tool withholding, trace propagation, round cap, retries. Per-request admission and metering exist only with it. */
  readonly requestOptions: boolean;
  /** Reply text reaches the host while the turn runs. */
  readonly replyStreaming: boolean;
  /** Committed history may be replaced by a summary and the conversation continued. */
  readonly compaction: boolean;
  /** Provider or model may change after the session is built. */
  readonly reconfiguration: boolean;
  /** A turn may park on a saved approval and resume later. */
  readonly parkedApprovals: boolean;
  /** How a later turn reaches the model: from the saved messages alone; not at all; from state the provider holds live; or also from a host-verified position after a restart. */
  readonly continuation: 'history' | 'none' | 'live' | 'restartable';
}

export type TExecutionCapability = Exclude<keyof IExecutionCapabilities, 'continuation'>;

const CAPABILITY_KEYS: readonly TExecutionCapability[] = [
  'modelRequests',
  'requestOptions',
  'replyStreaming',
  'compaction',
  'reconfiguration',
  'parkedApprovals',
];

const CONTINUATIONS: readonly IExecutionCapabilities['continuation'][] = [
  'history',
  'none',
  'live',
  'restartable',
];

/** A feature asked for a capability the session's provider does not offer. */
export class ExecutionCapabilityError extends AgentRuntimeError {
  readonly code = 'EXECUTION_CAPABILITY_UNAVAILABLE';
  readonly category = 'user' as const;
  readonly recoverable = false;

  constructor(
    readonly provider: string,
    readonly capability: TExecutionCapability,
    readonly use: string,
  ) {
    super(`${use} needs ${capability}, which provider ${provider} does not offer`);
  }
}

/** A managed provider broke a rule of the host protocol. */
export class ManagedProtocolError extends AgentRuntimeError {
  readonly code = 'MANAGED_PROTOCOL_VIOLATION';
  readonly category = 'provider' as const;
  readonly recoverable = false;

  constructor(
    readonly provider: string,
    readonly rule: string,
  ) {
    super(`Managed provider ${provider} broke the host protocol: ${rule}`);
  }
}

/** A managed provider's native run ended the turn without a reply. */
export class ManagedTurnRefusedError extends AgentRuntimeError {
  readonly code = 'MANAGED_TURN_REFUSED';
  readonly category = 'provider' as const;
  readonly recoverable = false;
  readonly detail: ProviderError | undefined;

  constructor(
    readonly provider: string,
    readonly reason: 'connection-ended' | 'provider',
    detail?: ProviderError,
  ) {
    super(`Managed turn on provider ${provider} was refused: ${reason}`);
    this.detail = detail;
  }
}

/** A chat provider answers true to every capability and continues from the saved messages. */
const MODEL_STEP_CAPABILITIES: IExecutionCapabilities = {
  modelRequests: true,
  requestOptions: true,
  replyStreaming: true,
  compaction: true,
  reconfiguration: true,
  parkedApprovals: true,
  continuation: 'history',
};

export function executionCapabilities(provider: TExecutionProvider): IExecutionCapabilities {
  if (!isManagedRunProvider(provider)) return { ...MODEL_STEP_CAPABILITIES };
  const continuation =
    provider.continuation === undefined
      ? 'none'
      : provider.restartFromCheckpoint === true
        ? 'restartable'
        : 'live';
  return {
    modelRequests: false,
    requestOptions: false,
    replyStreaming: false,
    compaction: false,
    reconfiguration: false,
    parkedApprovals: false,
    continuation,
  };
}

export function isExecutionCapabilities(value: unknown): value is IExecutionCapabilities {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    CAPABILITY_KEYS.every((key) => typeof record[key] === 'boolean') &&
    CONTINUATIONS.some((continuation) => continuation === record.continuation)
  );
}

/** Throws ExecutionCapabilityError naming the capability and the use that asked for it. */
export function requireCapability(
  provider: TExecutionProvider,
  capability: TExecutionCapability,
  use: string,
): void {
  if (!executionCapabilities(provider)[capability])
    throw new ExecutionCapabilityError(provider.name, capability, use);
}

/** The one narrowing from the provider slot to a chat provider. */
export function modelStepProvider(provider: TExecutionProvider, use: string): IAIProvider {
  requireCapability(provider, 'modelRequests', use);
  return provider as IAIProvider;
}
