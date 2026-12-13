import type { IAssistantMessage, IToolCall, TUniversalMessage } from './messages';
import type { IModelFactsPort } from './model-facts';
import type { IAIProvider, IChatOptions, ITokenUsageWithPromptCache } from './provider';
import type { IToolExecutionResult } from './tool';
import type { IToolSchema } from './tool-schema';

/** A complete assistant frame whose calls must be admitted together by the host. */
export type TManagedToolBatch = Omit<IAssistantMessage, 'toolCalls'> & {
  toolCalls: [IToolCall, ...IToolCall[]];
};

/** A durable host settlement associated with the native call and host action. */
export interface IManagedToolReceipt {
  toolCallId: string;
  actionId: string;
  result: IToolExecutionResult;
}

/** The committed history and tool projection provided at the start of a managed turn. */
export interface IManagedTurnInput {
  messages: readonly TUniversalMessage[];
  tools: readonly IToolSchema[];
  model: string;
  /** Host-owned live connection fence. A reconstructed Session cannot recreate it. */
  binding: IManagedConnectionBinding;
  /** Verified native prefix to attach before sending this turn. Present only after reconstruction. */
  restartPosition?: IManagedRestartPosition;
  /** The current host owns a durable writer and can acknowledge a private restart position. */
  checkpointNativeRestart?: true;
  options: Omit<
    IChatOptions,
    | 'tools'
    | 'model'
    | 'signal'
    | 'onTextDelta'
    | 'onThinkingDelta'
    | 'onProviderNativeRawPayload'
    | 'onModelEffortOutcome'
    | 'onModelFallback'
    | 'outboundTraceContext'
  >;
}

/** Opaque transcript identity made of the native session and message identifiers. */
export interface IManagedRestartPosition {
  readonly nativeSessionId: string;
  readonly nativeMessageId: string;
  /** A runtime-proved fingerprint of the private prefix, when the adapter validates one. */
  readonly nativeTranscriptDigest?: string;
  /** Binds the marker in nativeMessageId to SHA-256 digests of the exact saved prompt and reply. */
  readonly interruption?: {
    readonly nativePromptId: string;
    readonly nativeAssistantId: string;
    readonly hostMessageId: string;
    readonly promptDigest: string;
    readonly replyDigest: string;
  };
}

/** The committed host prefix a live native process may continue from. */
export interface IManagedConnectionBinding {
  version: 1;
  sessionId: string;
  connectionId: string;
  revision: number;
  actionFrontier: readonly string[];
  /** Tool-frame identities this connection has already committed. */
  frameIds: readonly string[];
}

export type TManagedTurnEvent =
  | { kind: 'thinking-delta'; frameId: string; text: string }
  | { kind: 'usage'; frameId: string; usage: ITokenUsageWithPromptCache };

/** A text final frame carries no deferred actions or unverified native continuation. */
export type TManagedTurnResult = Pick<IAssistantMessage, 'id' | 'role' | 'timestamp' | 'state'> & {
  content: string;
  toolCalls?: never;
  metadata?: never;
  parts?: never;
};

/** The adapter's positively identified terminal rejection before tool work. */
export interface IManagedTurnFailure {
  readonly kind: 'api-rejected';
  readonly messageId: string;
  /** The verified terminal HTTP status. */
  readonly status: 400 | 403 | 422;
}

/** Host-owned operations available only while the session turn is active. */
export interface IManagedTurnHost {
  readonly signal: AbortSignal;
  /**
   * Report a turn event. A usage event's `frameId` is the frame or reply its native request
   * produced; report it before submitting that frame, which the host journals with it. The host
   * records the report when `emit` is called, so the provider need not await it first; a report for
   * a frame already submitted is refused and ends the turn.
   */
  emit(event: TManagedTurnEvent): Promise<void>;
  /**
   * Report a positively verified terminal native rejection before any tool work. Throw the returned
   * error to end the turn. The host independently checks the turn and owns the committed failure.
   */
  settleFailure?(failure: IManagedTurnFailure): Error;
  /**
   * The host journals and validates the complete frame before admitting any of its effects.
   * Receipts are returned only after the corresponding results are durable.
   */
  execute(batch: TManagedToolBatch): Promise<readonly IManagedToolReceipt[]>;
}

/** A Session-owned, turn-scoped admission that becomes invalid when its claim is released. */
export interface IManagedTurnAdmission {
  readonly binding: IManagedConnectionBinding;
  readonly restartPosition?: IManagedRestartPosition;
  readonly checkpointNativeRestart?: true;
  assertActive(): void;
  /** Called once, immediately before native input is handed to the provider; refusals before it leave a connection intact. */
  beforeNativeInput(): void;
  /** Refuse a fork, compaction or changed tool projection before native input. */
  assertHistory(messages: readonly TUniversalMessage[]): void;
  /**
   * Called when the provider stopped the person's cancelled turn and kept its live process,
   * after the turn's records are in the conversation store.
   */
  onInterrupted?(): void;
  /** Called after an attested native failure has been recorded by the host. */
  onSettledFailure?(error: Error): void;
}

/** A provider that owns its native run and submits each complete tool batch to the host. */
export interface IManagedRunProvider extends IModelFactsPort {
  readonly kind: 'managed-run';
  readonly name: string;
  readonly version: string;
  /** Opts in to continuing committed turns on one live process; without it only a fresh conversation runs. */
  readonly continuation?: 'live-process';
  /**
   * Accepts a verified restart position with the caller-held binding. The adapter must verify that
   * its runtime and private transcript can attach at that position before sending new input.
   */
  readonly restartFromCheckpoint?: true;
  /**
   * Optionally identify the native prefix matching this newly committed host binding. Called only
   * after the host's conversation save is acknowledged. Omit a position the adapter cannot prove.
   */
  captureRestartPosition?(
    committed: IManagedConnectionBinding,
  ): IManagedRestartPosition | undefined;
  /**
   * Declares that the native process never carries, observes or alters the host's separate
   * helper requests (permission classification, naming): they run on an explicit model-step
   * helper provider with its own credentials and context. Without it `auto` mode stays refused.
   */
  readonly isolatesHelperRequests?: true;
  run(input: IManagedTurnInput, host: IManagedTurnHost): Promise<TManagedTurnResult>;
  validateConfig(): boolean;
  dispose?(): Promise<void>;
  close?(): Promise<void>;
}

/** Explicit model-step form for registries that use the discriminated contract. */
export interface IModelStepProvider extends IAIProvider {
  readonly kind: 'model-step';
}

/** Both new execution forms can be narrowed directly by their kind. */
export type TDiscriminatedExecutionProvider = IModelStepProvider | IManagedRunProvider;

/** Untagged model-step providers remain accepted during the compatibility window. */
export type TExecutionProvider = IAIProvider | TDiscriminatedExecutionProvider;

export class ManagedRunUnavailableError extends Error {
  readonly code = 'MANAGED_RUN_UNAVAILABLE';

  constructor(provider: string, reason?: string) {
    super(
      `Managed execution is not available for provider ${provider}${reason ? `: ${reason}` : ''}`,
    );
    this.name = 'ManagedRunUnavailableError';
  }
}

/**
 * A cancelled managed turn that the provider stopped without ending its live process. The process
 * keeps what the turn did, so the conversation can go on from it. `partial` is the cut-off reply
 * text the process kept, if any; the host records it as an interrupted reply.
 */
export class ManagedTurnInterruptedError extends Error {
  readonly code = 'MANAGED_TURN_INTERRUPTED';
  readonly partial: { readonly id: string; readonly content: string } | undefined;

  constructor(provider: string, partial?: { readonly id: string; readonly content: string }) {
    super(`Managed turn on provider ${provider} was cancelled`);
    this.name = 'ManagedTurnInterruptedError';
    this.partial = partial === undefined ? undefined : { id: partial.id, content: partial.content };
  }
}

/** A helper request provider must be a model-step provider; a managed one cannot answer chat. */
export class ManagedHelperProviderError extends Error {
  readonly code = 'MANAGED_HELPER_PROVIDER_INVALID';

  constructor(provider: string) {
    super(
      `helperProvider must be a model-step provider; managed provider ${provider} cannot serve helper requests`,
    );
    this.name = 'ManagedHelperProviderError';
  }
}

export function isManagedRunProvider(
  provider: TExecutionProvider,
): provider is IManagedRunProvider {
  return 'kind' in provider && provider.kind === 'managed-run';
}
