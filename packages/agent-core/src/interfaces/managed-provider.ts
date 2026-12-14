import type {
  IAssistantMessage,
  IToolCall,
  TUniversalMessage,
  TUniversalMessagePart,
} from './messages';
import type { IModelFactsPort } from './model-facts';
import type { IAIProvider } from './provider';
import type { ITokenUsageWithPromptCache } from './token-usage';
import type { IToolSchema } from './tool-schema';
import type { TToolParameters } from './types';

/** A complete assistant frame whose calls must be admitted together by the host. */
export type TManagedToolBatch = Omit<IAssistantMessage, 'toolCalls'> & {
  toolCalls: [IToolCall, ...IToolCall[]];
};

/** A durable host settlement associated with the native call and host action. */
export interface IManagedToolReceipt {
  toolCallId: string;
  actionId: string;
  /** The tool message the host committed for this call: what the model is to read. */
  observation: { content: string; parts?: TUniversalMessagePart[]; isError: boolean };
}

/** What a managed turn is prepared against: the committed history, the prompt not yet part of it, the tools and the model. */
export interface IManagedTurnInput {
  readonly history: readonly TUniversalMessage[];
  readonly prompt: string;
  readonly tools: readonly IToolSchema[];
  readonly model: string;
  /** Host-owned live connection fence. A reconstructed Session cannot recreate it. */
  readonly binding: IManagedConnectionBinding;
  /** The host-checked position to attach before sending this turn. Present only after reconstruction. */
  readonly restart?: IManagedRestartPosition;
}

/**
 * What a restartable provider proves about its native conversation after a settled turn. The host
 * checks `claims` against its own saved conversation and stores `state` without reading it; only
 * the provider that wrote `state` interprets it. Digests are lowercase hex SHA-256 of the UTF-8 text.
 */
export interface IManagedRestartPosition {
  /** What the host checks against its own saved conversation. */
  readonly claims:
    | { readonly after: 'completed' | 'rejected'; readonly messageId: string }
    | {
        readonly after: 'interrupted';
        readonly messageId: string;
        readonly promptDigest: string;
        readonly replyDigest: string;
      };
  /** Provider-owned; the host stores it and hands it back unread. */
  readonly state: {
    readonly kind: string;
    readonly version: number;
    readonly value: TToolParameters;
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
  /** The native run is alive and working; it carries nothing the host records. */
  | { kind: 'activity' }
  | { kind: 'thinking-delta'; frameId: string; text: string }
  | { kind: 'usage'; frameId: string; usage: ITokenUsageWithPromptCache };

/**
 * How the provider attests that its native turn ended, as plain data the host reads without
 * running any provider code. A provider rejects only for what it cannot attest.
 */
export type TManagedTurnOutcome =
  | {
      readonly kind: 'completed';
      readonly reply: { readonly id: string; readonly content: string };
    }
  /** The host's cancel was stopped cleanly and the connection kept; `partial` is the cut-off reply. */
  | {
      readonly kind: 'interrupted';
      readonly partial?: { readonly id: string; readonly content: string };
    }
  /** The model service refused the request before any reply or tool activity. */
  | {
      readonly kind: 'rejected';
      readonly messageId: string;
      readonly failure: { readonly status?: number; readonly type?: string };
    };

/** What the host settled for one managed turn, handed to the Session once its records are committed. */
export interface IManagedTurnSettlement {
  readonly executionId: string;
  readonly outcome: TManagedTurnOutcome['kind'];
  /** The reply, the interrupted message (the host's own when no partial was kept) or the recorded rejection. */
  readonly messageId: string;
  /** Frames and actions whose journal append was acknowledged this turn, a frame a cancel cut included. */
  readonly frameIds: readonly string[];
  readonly actionIds: readonly string[];
}

/** The binding after a settled turn: one more revision, its frames and actions appended; undefined when an identity repeats. */
export function advanceManagedBinding(
  binding: IManagedConnectionBinding,
  settled: Pick<IManagedTurnSettlement, 'frameIds' | 'actionIds'>,
): IManagedConnectionBinding | undefined {
  const actionFrontier = [...binding.actionFrontier, ...settled.actionIds];
  const frameIds = [...binding.frameIds, ...settled.frameIds];
  if (
    new Set(actionFrontier).size !== actionFrontier.length ||
    new Set(frameIds).size !== frameIds.length
  )
    return undefined;
  return { ...binding, revision: binding.revision + 1, actionFrontier, frameIds };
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
   * The host journals and validates the complete frame before admitting any of its effects.
   * Receipts are returned only after the corresponding results are durable.
   */
  execute(batch: TManagedToolBatch): Promise<readonly IManagedToolReceipt[]>;
}

/** A Session-owned, turn-scoped admission that becomes invalid when its claim is released. */
export interface IManagedTurnAdmission {
  readonly binding: IManagedConnectionBinding;
  readonly restart?: IManagedRestartPosition;
  /**
   * Refusable, changes nothing: the fence still matches this committed history, the offered tools
   * and the model, and the record writer is held.
   */
  check(history: readonly TUniversalMessage[]): void;
  /** The turn claim is held and the turn is not cancelled. */
  assertActive(): void;
  /**
   * Called once, in the same synchronous step as and immediately before the commit of the turn's
   * user message. From here the turn ends in a settlement or the conversation's continuation ends.
   */
  begin(): void;
  /** Called once, when the provider attested how the turn ended and the host committed its records. */
  settle(settlement: IManagedTurnSettlement): void;
}

/** A turn the provider has verified it can run, holding nothing a refused or cancelled turn would have to undo. */
export interface IManagedPreparedTurn {
  run(host: IManagedTurnHost): Promise<TManagedTurnOutcome>;
}

/**
 * The provider's answer to a turn before any input reaches it: ready to run, or refused because the
 * connection it would continue has ended or its own configuration cannot serve a turn.
 */
export type TManagedPreparation =
  | { readonly kind: 'ready'; readonly turn: IManagedPreparedTurn }
  | { readonly kind: 'refused'; readonly reason: 'connection-ended' | 'provider' };

/**
 * How a provider continues a conversation across turns. `release` ends one connection and is
 * called once for each connection the host ends; a restart reuses the saved binding's connection
 * id, so an id can be released again for the connection that restart opened. A provider frees what
 * it holds for it.
 */
export type TManagedContinuation =
  /** Only a fresh conversation runs. */
  | { readonly mode: 'fresh' }
  /** A later turn continues on state this provider holds live under the host's binding. */
  | { readonly mode: 'live'; release(connectionId: string): void }
  /** Live, and also continuable from a host-verified position after the live state is gone. */
  | {
      readonly mode: 'restartable';
      release(connectionId: string): void;
      /**
       * Identify the native prefix matching this newly committed host binding. Called only after the
       * host's conversation save is acknowledged; undefined when the provider cannot prove one.
       */
      position(committed: IManagedConnectionBinding): IManagedRestartPosition | undefined;
      /** The host sealed the position captured for this binding. */
      sealed(committed: IManagedConnectionBinding): void;
    };

/** A provider that owns its native run and submits each complete tool batch to the host. */
export interface IManagedRunProvider extends IModelFactsPort {
  readonly kind: 'managed-run';
  readonly name: string;
  readonly version: string;
  readonly continuation: TManagedContinuation;
  /**
   * Whether the native process never carries, observes or alters the host's separate helper
   * requests (permission classification, naming): they run on an explicit model-step helper
   * provider with its own credentials and context. When false `auto` mode stays refused.
   */
  readonly isolatesHelperRequests: boolean;
  /**
   * After the host's abort, a run settles within this many milliseconds; a run still pending then
   * is ended by the host as a failure and its port is closed.
   */
  readonly stopWithinMs: number;
  /**
   * Verify that this turn can run, attaching a verified restart position when one is given, and
   * change nothing a turn that is then refused or cancelled would have to undo. The turn's prompt
   * reaches the native process only through the returned turn's `run`.
   */
  prepare(input: IManagedTurnInput, signal: AbortSignal): Promise<TManagedPreparation>;
  close(): Promise<void>;
}

/** The provider slot: a chat provider or a managed-run provider. */
export type TExecutionProvider = IAIProvider | IManagedRunProvider;

/**
 * Kept only for packages still built against the published SDK; the workspace packages refuse
 * through `ExecutionCapabilityError`.
 */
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
 * A helper request provider must be a model-step provider. Kept only for packages still built
 * against the published SDK; the workspace packages refuse through `ExecutionCapabilityError`.
 */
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
