import type {
  TAgentExecutionConfig as IAgentConfig,
  IAssistantMessage,
  TExecutionEventCallback,
} from '../interfaces/agent';
import type { TUniversalMessage } from '../interfaces/messages';
import type { IProviderCapabilityTable } from '../interfaces/model-capability';
import type { IProviderCapabilities } from '../interfaces/provider-capabilities';
import type { IModelRef } from '../interfaces/role-model';
import type {
  IChatOptions,
  IToolSchema,
  TTextDeltaCallback,
  TThinkingDeltaCallback,
  TToolChoice,
} from '../interfaces/provider';
import type { IDeferredToolCatalog } from '../interfaces/tool-search';
import type { IRunTraceContext } from '../interfaces/trace-context';
import type { TMetadata } from '../interfaces/types';
import type { IExecutionJournal } from '../interfaces/execution-journal';
import type { IModelLimits } from '../interfaces/model-facts';
import type { IModelPrice } from '../context/model-pricing';
import type { IManagedTurnAdmission } from '../interfaces/managed-provider';
import type { ProviderCallJoin } from './provider-call-join';

/** Preview length for general content truncation */
export const PREVIEW_LENGTH = 100;

/** Preview length for content previews in event data */
export const CONTENT_PREVIEW_LENGTH = 200;

/** Preview length for short previews in debug logs */
export const SHORT_PREVIEW_LENGTH = 50;

/** Average words per minute for reading time estimation */
export const WORDS_PER_MINUTE = 200;

/** Threshold for high complexity response length */
export const HIGH_COMPLEXITY_THRESHOLD = 1000;

/** Threshold for medium complexity response length */
export const MEDIUM_COMPLEXITY_THRESHOLD = 300;

/** Threshold for high input complexity character count */
export const HIGH_INPUT_COMPLEXITY_THRESHOLD = 200;

/** Threshold for medium input complexity character count */
export const MEDIUM_INPUT_COMPLEXITY_THRESHOLD = 50;

/** Number of recent messages to show in debug logs */
export const LAST_MESSAGES_SLICE = -5;

/** Radix for random ID generation */
export const ID_RADIX = 36;

/** Length of random portion of generated IDs */
export const ID_RANDOM_LENGTH = 9;

/**
 * Provider and tools information resolved at the start of execution
 */
export interface IResolvedProviderInfo {
  provider: {
    chat: (messages: TUniversalMessage[], options: IChatOptions) => Promise<TUniversalMessage>;
    /**
     * What this provider's models can do, so the turn can ask whether THIS model
     * can do what the request needs. Structurally typed like `chat` above — this seam names what it
     * uses rather than depending on the whole provider interface.
     */
    capabilityTable?: () => IProviderCapabilityTable | undefined;
    /** Provider-hosted tools that may run independently of the host tool catalog. */
    getCapabilities?: () => IProviderCapabilities;
    /** Explicit per-request cache safety and configuration scope. See `IAIProvider`. */
    textResponseCacheScope?: (options: IChatOptions) => string | undefined;
    /**
     * Whether this provider is pointed at its vendor's own endpoint. Separate from the
     * table on purpose — a provider with no verified capability table must still be able to say it
     * is behind a gateway.
     */
    endpointIsVendorDefault?: () => boolean;
    /** Whether this provider can carry a trusted `traceparent`. See `IAIProvider`. */
    canPropagateTraceContext?: () => boolean;
    /** Where a request for a model goes first in a run. See `IAIProvider`. */
    resolveModelRoute?: (model: string, executionId?: string) => IModelRef;
    /** What this provider states about the model a request goes to. See `IModelFactsPort`. */
    modelLimits?: (model: string, executionId?: string) => IModelLimits | undefined;
    modelPrice?: (model: string, executionId?: string) => IModelPrice | undefined;
  };
  currentInfo: { provider: string };
  aiProviderInfo: {
    providerName: string;
    model: string;
    temperature: number | undefined;
    maxTokens: number | undefined;
  };
  toolsInfo: Array<{
    name: string;
    description: string;
    parameters: string[];
  }>;
  /**
   * The tools the model is offered, read PER ROUND — never a per-run snapshot. A deferred
   * tool loaded by a round-N tool call is on the wire in round N+1, which is what a search tool
   * needs and what the snapshot this replaced made impossible.
   */
  readAvailableTools: () => IToolSchema[];
  /** The catalog a forcing `toolChoice` loads through before the request is asserted. */
  deferredTools: IDeferredToolCatalog;
}

/** Consecutive model rounds with an unavailable tool call before the loop force-summarizes. */
export const MAX_CONSECUTIVE_UNKNOWN_TOOL_FAILURE_ROUNDS = 2;

/**
 * Mutable state tracked across execution rounds
 */
export interface IExecutionRoundState {
  toolsExecuted: string[];
  /** Whether each tool call that ran succeeded, in the order the calls ran. */
  toolCallOutcomes: Array<{ id?: string; name: string; success: boolean }>;
  currentRound: number;
  runningAssistantCount: number;
  lastTrackedAssistantMessage: IAssistantMessage | undefined;
  /** Cumulative input tokens from API responses (authoritative, not estimated) */
  cumulativeInputTokens: number;
  /** Consecutive model rounds that produced at least one unavailable tool call. */
  consecutiveUnknownToolFailureRounds: number;
  /** Optional instruction used when forcing a final response after loop guard trips. */
  forcedSummaryInstruction?: string;
  /** Tracks how many times each (toolName, inputHash) pair has been called this turn. */
  sameToolInputCounts: Map<string, number>;
  /**
   * The ORIGINAL value a provider call threw, when a round ended in a provider failure.
   *
   * The failure used to survive only as `Request failed: ${message}` prose in the
   * conversation store, and the final result's `error` was rebuilt from that display string —
   * class, `code`, `category`, `recoverable`, stack and `cause` all destroyed by the round trip.
   * Carrying the thrown value itself is the only representation that loses nothing.
   */
  providerFailure?: unknown;
}

/**
 * Error with optional execution-specific properties
 */
export interface IExecutionError extends Error {
  executionId?: string;
  toolName?: string;
  error?: Error;
}

/**
 * Type guard to check if error has execution properties
 */
export function isExecutionError(error: Error): error is IExecutionError {
  return 'executionId' in error || 'toolName' in error;
}

/**
 * Execution context for service operations.
 * Applies Type Deduplication Rule: Use standardized metadata type
 */
export interface IExecutionContext {
  /**
   * Display attribution, stored on the user message so a transcript reader
   * can tell a peer's turn from the operator's. Never an authorization input.
   */
  driverId?: string;
  /** Where the turn came from, stored beside `driverId` on the user message. Display only. */
  turnSource?: string;
  conversationId?: string;
  sessionId?: string;
  userId?: string;
  messages: TUniversalMessage[];
  config: IAgentConfig;
  metadata?: TMetadata;
  startTime: Date;
  executionId: string;
  /** AbortSignal for cancelling execution */
  signal?: AbortSignal;
  /** Join an aborted/timed-out provider call before completing; an uncooperative call may remain pending. */
  awaitProviderSettlement?: boolean;
  /** Per-run streaming text callback. */
  onTextDelta?: TTextDeltaCallback;
  /** Per-run reasoning-text callback. */
  onThinkingDelta?: TThinkingDeltaCallback;
  /** Per-run replay event callback for provider/tool execution boundaries. */
  onExecutionEvent?: TExecutionEventCallback;
  executionJournal?: IExecutionJournal;
  managedTurn?: IManagedTurnAdmission;
  /** Per-run model/tool round limit. Use 0 for no core round cap. */
  maxExecutionRounds?: number;
  /** Max times the same tool may be called with identical input before aborting. Unset = no limit. */
  maxSameToolInputs?: number;
  /** Tool-only turn ending counts as completion — skip the forced summary call. */
  allowToolOnlyCompletion?: boolean;
  /** Run-scoped max output tokens override — wins over `defaultModel.maxTokens`. */
  maxTokens?: number;
  /** Run-scoped temperature override — wins over `defaultModel.temperature`. */
  temperature?: number;
  /** Run-scoped tool-invocation directive — wins over `defaultModel.toolChoice`. */
  toolChoice?: TToolChoice;
  /** Leave provider-hosted tools out of this run's requests. See `IRunOptions`. */
  withholdHostedTools?: boolean;
  /**
   * Run-scoped EPHEMERAL system context — a transient system-role block added to the
   * provider request for this run only, NEVER written to the conversation store. See `IRunOptions`.
   */
  ephemeralSystemContext?: string;
  /** Run-scoped trusted trace context for invoked provider calls. See `IRunOptions`. */
  traceContext?: IRunTraceContext;
  /** The run's calls whose cost is still on its way; the run waits on it before it resolves. */
  providerCalls?: ProviderCallJoin;
}

/**
 * Execution result containing the response and execution metadata
 */
export interface ICoreExecutionResult {
  response: string;
  messages: TUniversalMessage[];
  executionId: string;
  duration: number;
  tokensUsed?: number;
  toolsExecuted: string[];
  success: boolean;
  error?: Error;
  /** Whether execution was interrupted by abort */
  interrupted?: boolean;
}

/**
 * History statistics type returned by ConversationHistory.getStats()
 */
export interface IHistoryStats {
  totalConversations: number;
  conversationIds: string[];
  totalMessages: number;
}

/**
 * Plugin statistics type - using a simpler structure
 */
export interface IExecutionServicePluginStats {
  pluginCount: number;
  pluginNames: string[];
  historyStats: IHistoryStats;
}

/**
 * Count words in text without allocating an intermediate array.
 * Avoids the cost of split(/\s+/) in hot paths.
 */
export function countWords(text: string): number {
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const isSpace = text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r';
    if (!isSpace && !inWord) {
      count++;
      inWord = true;
    } else if (isSpace) {
      inWord = false;
    }
  }
  return count;
}
