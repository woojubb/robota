import type { ICacheOptions } from './cache';
import type { IUserInteraction } from './interaction';
import type { TUniversalMessageMetadata, TUniversalMessage } from './messages';
import type { TExecutionProvider } from './managed-provider';
import type {
  IAIProvider,
  TProviderConfigValue,
  TModelEffortSelection,
  TToolChoice,
  TProviderOwnership,
} from './provider';
import type { IResponseFormatConfig, ISafetySetting } from './response-format';
import type { IRunOptions } from './run-options';
import type { TToolSearchSetting } from './tool-search';
import type { IToolExecutionPolicy } from './tool';
import type { IToolCall } from './messages';
import type { TConfigValue } from './types';
import type { IModule } from '../abstracts/abstract-module-types';
import type {
  IPluginContract,
  IPluginOptions,
  IPluginStats,
} from '../abstracts/abstract-plugin-types';
import type { IToolWithEventService } from '../abstracts/abstract-tool-types';
import type { IEventService, IOwnerPathSegment } from '../interfaces/event-service';
import type { TUtilLogLevel } from '../utils/logger';

export type {
  IRunOptions,
  IManagedRunOptions,
  TExecutionEventCallback,
  TExecutionEventData,
} from './run-options';

export type {
  TUniversalMessage,
  TUniversalMessageMetadata,
  IBaseMessage,
  IUserMessage,
  IAssistantMessage,
  ISystemMessage,
  IToolMessage,
  IToolCall,
  TUniversalMessageRole,
} from './messages';

/**
 * IExecutionContextInjection
 *
 * Minimal context payload used to inject an existing ownerPath into a new agent instance
 * (e.g., when a tool creates an agent and must preserve absolute ownerPath semantics).
 *
 * NOTE: This is intentionally NOT ToolExecutionContext. ToolExecutionContext is for tool calls
 * and requires toolName/parameters; agent creation only needs ownerPath and execution linkage.
 */
export interface IExecutionContextInjection {
  ownerPath?: IOwnerPathSegment[];
  parentExecutionId?: string;
  rootExecutionId?: string;
  executionLevel?: number;
  sourceId?: string;
}

// Provider config value types are owned by provider axis (`interfaces/provider.ts`).

/**
 * Provider-specific configuration
 */
export interface IAgentProviderConfig {
  openai?: {
    apiKey?: string;
    baseURL?: string;
    organization?: string;
    [key: string]: TProviderConfigValue | undefined;
  };
  anthropic?: {
    apiKey?: string;
    baseURL?: string;
    [key: string]: TProviderConfigValue | undefined;
  };
  google?: {
    apiKey?: string;
    projectId?: string;
    location?: string;
    [key: string]: TProviderConfigValue | undefined;
  };
  [provider: string]: Record<string, TProviderConfigValue | undefined> | undefined;
}

/**
 * Agent configuration options - New design with aiProviders array and defaultModel
 */
export interface IAgentConfig {
  id?: string;
  name: string;
  aiProviders: IAIProvider[];
  /** Registration names whose close responsibility differs from the owned default. */
  providerOwnership?: Readonly<Record<string, TProviderOwnership>>;
  defaultModel: {
    provider: string;
    model: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    /** Reasoning-effort dial threaded to the provider request builder per call. */
    effort?: TModelEffortSelection;
    /** Default tool-invocation directive for every run. `IRunOptions.toolChoice` wins. */
    toolChoice?: TToolChoice;
  };

  // Tools and plugins
  tools?: Array<IToolWithEventService>;
  /**
   * Host-owned per-round policy. Absent declarations serialize unknown shared-state operations.
   * For journaled batches, the scheduling Map must have standard native iteration, and its entries
   * must yield plain, cloneable records and dense arrays from the current runtime realm. Extra
   * fields, subclasses, accessors and malformed entries are rejected before dispatch. An entry
   * backed by a proxy is reduced to its data snapshot; its dynamic behavior is not retained.
   * The policy callback's selected fields are read once and detached before dispatch.
   */
  toolExecutionPolicy?: (calls: readonly IToolCall[]) => IToolExecutionPolicy;
  /**
   * Whether tools that declare `deferLoading` are withheld from the model until loaded.
   * `'auto'` (the default) decides by threshold — `resolveToolSearchMode` — so a small tool set is
   * never deferred; `'on'` and `'off'` force the answer. Read on every round, never snapshotted.
   */
  toolSearch?: TToolSearchSetting;
  /**
   * Whether a registered tool is shown to the model at all. Read on every projection, so a live
   * rule change is reflected by the next round; a hidden tool is absent from the offered set and
   * from the deferred-tool catalogue alike (a bare-name deny removes the tool).
   */
  isToolVisible?: (toolName: string) => boolean;
  plugins?: Array<IPluginContract<IPluginOptions, IPluginStats>>;

  // Modules for extended functionality
  modules?: IModule[];

  // System configuration
  systemMessage?: string;
  systemPrompt?: string;
  /** The host's context budget. It wins over what the provider declares. */
  contextMaxTokens?: number;
  /**
   * Remediation hint appended to the core-emitted context hard-capacity notice. The core
   * default is product-neutral; a surface tier may inject product-specific wording here
   * (e.g. its own compaction command). See execution-round-context.
   */
  contextCapacityHint?: string;

  // Conversation management
  conversationId?: string;
  sessionId?: string;
  userId?: string;
  /**
   * Run-isolated (stateless) mode. Default `true`: history accumulates for the
   * instance's lifetime and the FULL history is sent to the provider on EVERY call — token cost
   * grows every turn. Set `false` to make the conversation store ephemeral per run: a run executes
   * on whatever is currently in the store (system prompt + any injected context + the prompt), and
   * the store resets after the run settles, so nothing accumulates across runs (the system prompt
   * re-applies on the next run). Equivalent to calling `clearHistory()` around every run, but
   * declared once and immune to a missed clear. `getHistory()` after a run returns empty in this
   * mode — read the response from the run's return value or execution events.
   */
  retainHistory?: boolean;

  // Metadata and context
  metadata?: TUniversalMessageMetadata;
  context?: Record<string, TConfigValue>;

  // Logging configuration
  logging?: {
    level?: TUtilLogLevel;
    enabled?: boolean;
    format?: string;
    destination?: string;
  };

  // Provider-specific configurations
  providerConfig?: IAgentProviderConfig;

  // Execution options
  responseFormat?: IResponseFormatConfig;
  safetySettings?: ISafetySetting[];

  // Performance and limits
  timeout?: number;
  /**
   * Default maximum execution rounds per run (round = one model call + its requested tool
   * executions; see `IRunOptions.maxExecutionRounds` for the full semantics). 0 = no cap.
   */
  maxExecutionRounds?: number;
  maxSameToolInputs?: number;
  retryAttempts?: number;
  rateLimiting?: {
    enabled?: boolean;
    maxRequests?: number;
    windowMs?: number;
  };

  // Event tracking
  eventService?: IEventService;

  // 🎯 [CONTEXT-INJECTION] Execution context for hierarchical agent management
  executionContext?: IExecutionContextInjection;

  // Execution caching
  cache?: ICacheOptions;

  /**
   * Injected "ask the user" port. When present, tool executions receive it as
   * `IToolExecutionContext.ask` so a model-invoked tool (AskUserQuestion) can solicit a structured
   * answer. Absent in headless/automation contexts.
   */
  ask?: IUserInteraction['ask'];
}

/** Agent configuration for a registry containing either execution contract. */
export type TAgentExecutionConfig = Omit<IAgentConfig, 'aiProviders'> & {
  aiProviders: TExecutionProvider[];
};

/**
 * Agent template interface
 */
export interface IAgentTemplate {
  id: string;
  name: string;
  description?: string;
  category?: string;
  tags?: string[];
  config: IAgentConfig;
  version?: string;
  author?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Run options whose `output` is pinned to a concrete schema type.
 * Built with `Omit` rather than an intersection on `output` because Zod v3 object
 * schemas are not assignable to intersections containing themselves (deepPartial
 * variance), which would silently knock out the typed overloads.
 */
export type TRunOptionsWithOutput<TOutput> = Omit<IRunOptions, 'output'> & { output: TOutput };

/**
 * Generic agent interface with type parameters for enhanced type safety
 *
 * @template TConfig - Agent configuration type (defaults to IAgentConfig for backward compatibility)
 * @template TContext - Execution context type (defaults to IRunOptions for backward compatibility)
 * @template TUniversalMessage - Message type (defaults to TUniversalMessage for backward compatibility)
 */
export interface IAgent<
  TConfig = IAgentConfig,
  TContext = IRunOptions,
  TMessage = TUniversalMessage,
> {
  /**
   * Configure the agent with type-safe configuration
   */
  configure?(config: TConfig): Promise<void>;

  /**
   * Run agent with user input and type-safe context
   */
  run(input: string, context?: TContext): Promise<string>;

  /** Streams the turn's text deltas and returns its final assistant text. */
  runStream(input: string, context?: TContext): AsyncGenerator<string, string, never>;

  /**
   * Get conversation history with type-safe messages
   */
  getHistory(): TMessage[];

  /**
   * Clear conversation history
   */
  clearHistory(): void;
}
