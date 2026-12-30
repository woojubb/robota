/**
 * @robota-sdk/agent-core — public API surface.
 * @packageDocumentation
 */

// Core interfaces, abstracts, utils
export * from './interfaces';
export { snapshotToolProvenance, withToolProvenance } from './utils/tool-provenance';
export * from './abstracts';
export * from './utils';
export { managedFailureRecord, readManagedExecution } from './services/execution-journal';
export type { IManagedExecutionRead } from './services/execution-journal';
export { assertRawJournalPolicyRecords } from './services/execution-batch-policy';
export { assertManagedOptions } from './services/execution-managed-preflight';
export type {
  TManagedOptionRule,
  TManagedOptionTable,
} from './services/execution-managed-preflight';

// Schema utilities: Zod→JSON-schema conversion (SSOT), structured output, closure
export * from './schema/index';

// Provider integration types
export type {
  IToolSchema,
  IProviderOptions,
  IChatOptions,
  TModelEffort,
  TModelEffortSelection,
  IModelEffortOutcome,
  IModelEffortResolution,
  IProviderModelEffortTable,
  TModelEffortOutcomeCallback,
  TToolChoice,
  IProviderCapabilities,
  IProviderFunctionCallingCapability,
  IProviderNativeWebToolCapabilities,
  IProviderNativeWebToolCapability,
  IProviderNativeWebToolRequest,
  IProviderNativeRawPayloadEvent,
  TTextDeltaCallback,
  TThinkingDeltaCallback,
  TProviderNativeRawPayload,
  TProviderNativeRawPayloadCallback,
  TProviderNativeRawPayloadKind,
  IAIProvider,
  IProviderDefinitionConfig,
  TProviderCredentialReference,
  TProviderCredentialResolver,
  IProviderCredentialRequirement,
  IProviderDefinition,
  TProviderDefinition,
  IProviderModelCatalogEntry,
  IProviderProbeResult,
  IProviderProfileConfig,
  IProviderProfileDefaults,
  IProviderEndpoint,
  IProviderSetupHelpLink,
  IProviderSetupStepDefinition,
  TProviderCredentialField,
  TProviderModelCapability,
  TProviderModelLifecycle,
  TProviderSetupField,
  TProviderSetupHelpLinkKind,
  IMediaOutputRef,
  IProviderMediaError,
  TProviderMediaResult,
  IInlineImageInputSource,
  IUriImageInputSource,
  TImageInputSource,
  IImageGenerationRequest,
  IImageEditRequest,
  IImageComposeRequest,
  IImageGenerationResult,
  IImageGenerationProvider,
  IVideoGenerationRequest,
  IVideoJobAccepted,
  IVideoJobSnapshot,
  IVideoGenerationProvider,
  IMediaProviderConfig,
  IMediaProviderCredentialRequirement,
  IMediaProviderDefinition,
} from './interfaces';
export {
  assertProviderNativeWebToolsAvailable,
  createDefaultProviderCapabilities,
  getProviderCapabilities,
  readNativeWebSearchOption,
} from './interfaces';

export { isImageGenerationProvider, isVideoGenerationProvider } from './interfaces/media-provider';
export {
  createImageProviderFromDefinition,
  createVideoProviderFromDefinition,
  resolveMediaProviderConfig,
} from './providers/media-provider-factory.js';
export type { IMediaProviderOverrides } from './providers/media-provider-factory.js';
export {
  findProviderDefinition,
  formatSupportedProviderTypes,
  getIncompatibleCredentialMessage,
  getProviderCredentialRequirement,
  credentialMustBeReference,
} from './interfaces';
export { normalizeProviderConfig, createProviderFromConfig } from './providers/provider-factory.js';

// Message types
export type { IToolCall, IUserMessage, ISystemMessage, IToolMessage } from './interfaces/agent';
export type {
  TToolParameters,
  IToolResult,
  IToolAppView,
  IToolExecutionContext,
} from './interfaces/tool';
export type { IToolExecutionResult } from './interfaces/tool';
export type {
  TUniversalMessage,
  IAssistantMessage,
  TUniversalMessageMetadata,
  ITextMessagePart,
  IInlineImageMessagePart,
  IUriImageMessagePart,
  IInlineAudioMessagePart,
  IResourceLinkMessagePart,
  TEmbeddedResourceMessagePart,
  TUniversalMessagePart,
} from './interfaces/messages';

// Message type guards and utilities
export {
  PROVIDER_CONTINUATION_METADATA_KEY,
  isUserMessage,
  isAssistantMessage,
  isSystemMessage,
  isToolMessage,
  isChatEntry,
  chatEntryToMessage,
  messageToHistoryEntry,
  getMessagesForAPI,
} from './interfaces/messages';

export type { IHistoryEntry } from './interfaces/messages';

// Message factories (inline re-export avoids rollup-plugin-dts conflicts)
export {
  createUserMessage,
  createAssistantMessage,
  createSystemMessage,
  createToolMessage,
} from './managers/conversation-history-manager';

// Provider types
export type { IProviderRequest, IRawProviderResponse } from './interfaces/provider';
export { AbstractAIProvider } from './abstracts/abstract-ai-provider';

// Executors
export { LocalExecutor, type IAIProviderInstance } from './executors/local-executor';
export { AbstractExecutor } from './abstracts/abstract-executor';
export type {
  IExecutor,
  IChatExecutionRequest,
  IStreamExecutionRequest,
  IExecutorChatResult,
  IExecutorStreamMessageEvent,
  IExecutorStreamTerminalEvent,
  TExecutorStreamEvent,
  ILocalExecutorConfig,
} from './interfaces/executor';

// Environment reference utilities
export {
  ENV_REFERENCE_PREFIX,
  envReferenceName,
  isEnvReference,
  formatEnvReference,
  resolveEnvReference,
  hasUsableSecretReference,
} from './utils/env-ref.js';
export { createRecordEnvResolver } from './utils/env-resolver.js';
export { randomId } from './utils/random-id.js';
export { utf8ByteLength } from './utils/utf8-byte-length.js';
export { utf8Decode } from './utils/utf8-decode.js';
export { base64UrlDecode } from './utils/base64-url.js';
export { asObjectValue, isObjectRecord, isUniversalObject } from './interfaces/universal-value.js';
export { isJsonEqual } from './utils/json-equal.js';
export {
  isSnapshotableUniversalValue,
  isUniversalValueEqual,
} from './utils/universal-value-equal.js';
export {
  basenamePath,
  dirnamePath,
  isAbsolutePath,
  isRootedPath,
  joinPath,
  relativePath,
  relativeSegments,
  resolvePath,
  separatorOf,
} from './utils/portable-path.js';
export { constantTimeEqual, hmacSha256Hex, randomHex, sha1Hex, sha256Hex } from './utils/digest.js';
export { createBoundedOutput } from './utils/bounded-output.js';
export { shellArgumentForDisplay } from './utils/shell-argument.js';
export { LONGEST_TIMER_MS, requireTimerLimit } from './utils/timer-limit.js';
export type {
  IBoundedOutput,
  IBoundedOutputOptions,
  TOutputRetention,
} from './utils/bounded-output.js';
export type { TEnvResolver } from './utils/env-resolver.js';

// Logger
export { logger, SilentLogger, createLogger, type ILogger } from './utils/logger';

// Plugin system
export {
  conversationToolCallData,
  type TConversationToolCallData,
} from './plugins/event-emitter/conversation-tool-call';
export {
  EventEmitterPlugin,
  type TEventName,
  type IEventEmitterEventData,
  type TEventEmitterListener,
  type IEventEmitterPluginOptions,
  type IEventEmitterHierarchicalEventData,
} from './plugins/event-emitter-plugin';

// Tool registry primitives (SSOT) + the assembly-enforced residency invariant.
export {
  FunctionTool,
  ToolRegistry,
  assertResidentToolRemains,
  DEFERRED_WITHOUT_LOADER_MESSAGE,
} from './tool-registry';

// Core agent
export { ConversationAgent, ConversationAgent as Robota } from './core/conversation-agent';
export {
  DEFAULT_TOOL_RESULT_WARNING_CHARS,
  DEFAULT_TOOL_RESULT_HARD_CHARS,
  MAX_TOOL_RESULT_CHARS,
  ToolResultAdmissionError,
  admitToolResult,
  wasToolResultAdmitted,
  type IToolResultAdmissionOptions,
  type IToolResultSpillStore,
  type TToolResultAdmissionErrorCode,
} from './core/tool-result-admission';
export type { IDestroyResult } from './core/agent-lifecycle';

// Managers
export {
  AgentFactory,
  type IAgentFactoryOptions,
  type IAgentCreationStats,
  type IAgentLifecycleEvents,
} from './managers/agent-factory';
export {
  isRegistryTransactionError,
  lifecycleOf,
  runRegistryTransaction,
} from './managers/registry-transaction';
export type {
  IRegistryOwnedLifecycle,
  IRegistryTransactionError,
  IRegistryTransactionStep,
} from './managers/registry-transaction';
export { AgentTemplates, type ITemplateApplicationResult } from './managers/agent-templates';
export { ConversationHistory, ConversationStore } from './managers/conversation-history-manager';
export {
  collectAssistantUsageMetadata,
  readCommittedUsage,
  sumHistoryUsage,
  sumMessagesUsage,
  withCommittedUsage,
  type IAssistantUsageMetadata,
  type ISessionUsageTotals,
} from './services/execution-usage';

// Core types
export type {
  IAgent,
  IAgentConfig,
  TAgentExecutionConfig,
  IAgentTemplate,
  IRunOptions,
  IManagedRunOptions,
} from './interfaces/agent';

// Event history module
export type {
  IEventHistoryModule,
  IEventHistoryRecord,
  IEventHistorySnapshot,
} from './interfaces/history-module';
export { EventHistoryModule } from './services/history-module';
export { peerDriverOf, printablePeerDriver } from './services/message-origin';

// Event emitter (plugin)
export { EVENT_EMITTER_EVENTS } from './plugins/event-emitter/types';
export type { IEventEmitterPlugin, TExecutionEventName } from './plugins/event-emitter/types';
export { InMemoryEventEmitterMetrics } from './plugins/event-emitter/metrics';
export type {
  IEventEmitterMetrics,
  IEventEmitterMetricsSnapshot,
} from './plugins/event-emitter/metrics';

// Event service
export type {
  TEventExtensionValue,
  TEventUniversalValue,
  TEventLoggerData,
  IEventObjectValue,
} from './event-service/interfaces';
export {
  AbstractEventService,
  DEFAULT_ABSTRACT_EVENT_SERVICE,
  isDefaultEventService,
  bindEventServiceOwner,
  bindWithOwnerPath,
  DefaultEventService,
  StructuredEventService,
  ObservableEventService,
  composeEventName,
} from './event-service/event-service';
export { TASK_EVENTS, TASK_EVENT_PREFIX } from './event-service/task-events';
export { USER_EVENTS, USER_EVENT_PREFIX, type TUserEvent } from './event-service/user-events';
export {
  PROVIDER_CALL_EVENTS,
  PROVIDER_FALLBACK_EVENTS,
  readModelFallbackNotice,
  TOOL_BODY_EVENTS,
  TOOL_QUEUE_EVENTS,
  TOOL_PERMISSION_EVENTS,
  SPAN_EVENTS,
  SPAN_EVENT_PREFIX,
} from './event-service/span-events';
export type { TSpanEvent, ISpanCompletionEventData } from './event-service/span-events';
export { generateSpanId } from './event-service/event-service';
export {
  buildProviderCallObservation,
  buildManagedRequestObservation,
  readProviderCallObservation,
} from './services/provider-call-observation';
export type { IProviderCallObservationInput } from './services/provider-call-observation';
export { callProvider } from './services/provider-call';
export { ProviderCallJoin } from './services/provider-call-join';
export type {
  IProviderCall,
  IProviderCallResult,
  IProviderCallScope,
  TProviderCallRoute,
  TProviderChat,
} from './services/provider-call';

// Event constants (SSOT — do not hardcode strings)
export { EXECUTION_EVENTS, EXECUTION_EVENT_PREFIX } from './services/execution-service';
export { TOOL_EVENTS, TOOL_EVENT_PREFIX } from './services/tool-execution-service';
export { AGENT_EVENTS, AGENT_EVENT_PREFIX } from './agents/constants';

// Neutral multi-agent orchestration contracts + event-type unions
export {
  ORCHESTRATION_EVENTS,
  ORCHESTRATION_EVENT_PREFIX,
  type TOrchestrationEvent,
  type TOrchestrationPrimitive,
  type IOrchestrationStep,
  type ISequentialOrchestrationSpec,
  type IParallelOrchestrationSpec,
  type IHandoffOrchestrationSpec,
  type IOrchestrationDelegation,
  type IHierarchicalOrchestrationSpec,
  type IGroupChatOrchestrationSpec,
  type IOrchestrationStepResult,
  type IOrchestrationRunResult,
  type IOrchestrationEventData,
} from './orchestration';

export { ExecutionProxy, createExecutionProxy, withEventEmission } from './utils/execution-proxy';
export type { IExecutionProxyConfig } from './utils/execution-proxy-types';

// Permissions
// One re-export of the permissions sub-barrel rather than a hand-listed block, which would have to
// be edited every time the module gained a public name. `export *` cannot fall out of step with its
// owner.
export * from './permissions/index.js';

// Context window tracking
export type { IContextTokenUsage, IContextWindowState } from './context/index.js';
export type {
  IContextTokenEstimate,
  IContextTokenEstimateOptions,
  IMessageTokenUsage,
} from './context/index.js';
export type { IModelPrice, IModelRates } from './context/index.js';
export {
  CONTEXT_ESTIMATE_CHARS_PER_TOKEN,
  estimateContextTokensFromLength,
  estimateContextTokensFromMessages,
  estimateSerializedContextTokens,
  estimateToolSchemaTokens,
  formatTokenCount,
  readTokenUsageFromMessage,
  readTokenUsageFromMetadata,
  resolveContextWindow,
  estimateCallCost,
  foldCosts,
  foldCalls,
  foldCallsByModel,
  isMicroUsdAmount,
  isTokenCount,
  readCallUsage,
  usdToMicroUsd,
  readCostTotal,
} from './context/index.js';
export type { TCostTotal, ICallTotals, IModelCallTotals } from './context/index.js';

// Hooks
export type {
  THookEvent,
  TSessionEndReason,
  THooksConfig,
  IHookGroup,
  ICommandHookDefinition,
  IHttpHookDefinition,
  IPromptHookDefinition,
  IAgentHookDefinition,
  IGuardrailHookDefinition,
  THookDefinition,
  IGuardrailResult,
  TGuardrail,
  IHookInput,
  THookOutcome,
  IHookTypeExecutor,
  TTrackBackgroundHook,
} from './hooks/index.js';
export {
  BackgroundHooks,
  runHooks,
  GuardrailExecutor,
  decodeHookVerdict,
  isEnforcing,
} from './hooks/index.js';
