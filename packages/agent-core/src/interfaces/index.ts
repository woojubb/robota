// Interface exports - centralized types first
export * from './types';
export type {
  IToolActionIdentity,
  IToolContinuationPrompt,
  IToolWaitRequest,
  IToolWaitResponse,
  IToolWaitState,
  IToolContinuation,
} from './tool-continuation';
export type {
  IExecutionJournal,
  IRecoverableExecutionJournal,
  IExecutionRoundCheckpoint,
  IExecutionContinuationState,
  IJournalToolBatchPolicy,
  IResumeExecutionOptions,
  IResumeToolCallsOptions,
  IResumeToolCallsResult,
  TExecutionJournalRecord,
  TJournalModelOptions,
} from './execution-journal';

// Re-export specific types to avoid conflicts
export type {
  IAgentConfig,
  TAgentExecutionConfig,
  IAgentTemplate,
  IRunOptions,
  IManagedRunOptions,
  TExecutionEventCallback,
  TExecutionEventData,
} from './agent';

// Message contracts (single source of truth)
export type {
  TUniversalMessage,
  TUniversalMessageRole,
  TUniversalMessageMetadata,
  TMessageState,
  IBaseMessage,
  IUserMessage,
  IAssistantMessage,
  ISystemMessage,
  IToolMessage,
  IToolCall,
  ITextMessagePart,
  IInlineImageMessagePart,
  IUriImageMessagePart,
  IInlineAudioMessagePart,
  IResourceLinkMessagePart,
  TEmbeddedResourceMessagePart,
  TUniversalMessagePart,
} from './messages';

export type {
  IAIProvider,
  IToolSchema,
  IParameterSchema,
  IObjectParameterSchema,
  TJSONSchemaKind,
  TJSONSchemaEnum,
  TParameterDefaultValue,
  IChatOptions,
  TModelEffort,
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
  IProviderOptions,
  IProviderRequest,
  IRawProviderResponse,
  IProviderSpecificOptions,
  TProviderConfigValue,
  TProviderOwnership,
  IProviderRegistrationOptions,
  TProviderOptionValueBase,
} from './provider';
export type { ITokenUsage, ITokenUsageWithPromptCache } from './token-usage';
export type {
  IPendingProviderCallCost,
  IProviderCallSettlement,
  IProviderCallStatement,
  TProviderCallCost,
  TProviderCallUsage,
  TProviderCostUnknownReason,
} from './provider-settlement';
export type { TProviderCallObservation, TProviderCallSource } from './provider-call-observation';
export type { ISideCallRequest, TSideCall } from './side-call';
export type {
  TManagedToolBatch,
  IManagedToolReceipt,
  IManagedTurnInput,
  TManagedTurnEvent,
  TManagedTurnOutcome,
  IManagedTurnSettlement,
  IManagedTurnHost,
  IManagedTurnAdmission,
  IManagedPreparedTurn,
  TManagedPreparation,
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  TExecutionProvider,
  TManagedContinuation,
} from './managed-provider';
export {
  advanceManagedBinding,
  isManagedRunProvider,
  ManagedHelperProviderError,
  ManagedRunUnavailableError,
} from './managed-provider';
export type { IExecutionCapabilities, TExecutionCapability } from './execution-capabilities';
export {
  ExecutionCapabilityError,
  ManagedProtocolError,
  ManagedTurnRefusedError,
  executionCapabilities,
  isExecutionCapabilities,
  modelStepProvider,
  requireCapability,
} from './execution-capabilities';
export { isModelEffort, MODEL_EFFORT_VALUES } from './provider';
export type {
  IOutboundTraceContext,
  IRunTraceContext,
  ISubprocessTraceEnv,
  TSubprocessTraceClass,
} from './trace-context';
export { readStatedModelsOption } from './model-facts';
export type {
  IModelFactsPort,
  IModelLimits,
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
  ISourceDated,
  IStatedModelFacts,
  TStatedModels,
} from './model-facts';
export { createModelEffortOutcome, resolveModelEffort } from './model-effort-capability';
export type {
  IModelEffortCapability,
  IModelEffortOutcome,
  IModelEffortResolution,
  IProviderModelEffortTable,
  TModelEffortDisposition,
  TModelEffortNativeControl,
  TModelEffortOutcomeCallback,
  TModelEffortProviderDispatch,
  TModelEffortSelection,
} from './model-effort-capability';
export {
  assertProviderNativeWebToolsAvailable,
  createDefaultProviderCapabilities,
  readNativeWebSearchOption,
} from './provider-capabilities';
export { getProviderCapabilities } from './provider';

export type {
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
} from './provider-definition';
export {
  findProviderDefinition,
  formatSupportedProviderTypes,
  getIncompatibleCredentialMessage,
  getProviderCredentialRequirement,
  credentialMustBeReference,
} from './provider-definition';

// What a model can do, declared by the package that ships the adapter.
export {
  modelDeclaresCapability,
  resolveModelCapabilities,
  resolveModelCapability,
} from './model-capability.js';
export type { IModelCapabilityDeviation, IProviderCapabilityTable } from './model-capability.js';

// Which transport can carry a schema to a given model, and how sure that answer is.
export type {
  IProviderStructuredOutputCapability,
  TStructuredOutputMechanism,
  TStructuredOutputProvenance,
} from './structured-output-capability.js';

export type {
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
} from './media-provider';

export { isImageGenerationProvider, isVideoGenerationProvider } from './media-provider';

export type {
  IMediaProviderConfig,
  IMediaProviderCredentialRequirement,
  IMediaProviderDefinition,
} from './media-provider-definition';
export {
  findMediaProviderDefinition,
  isMediaProviderDefinition,
} from './media-provider-definition';

export type {
  TManagerToolParameters,
  IAIProviderManager,
  IExecutionProviderManager,
  IToolManager,
} from './manager';

// Tool residency vocabulary — the deferred-tool catalog port and the policy settings.
export type { IDeferredToolCatalog, TToolSearchMode, TToolSearchSetting } from './tool-search';
export { TOOL_SEARCH_TOOL_NAME } from './tool-search';

export type {
  ITool,
  IFunctionTool,
  IToolRegistry,
  IToolResult,
  IToolAppView,
  IToolProvenance,
  IToolCallScheduling,
  IToolExecutionPolicy,
  IToolExecutionResult,
  IToolExecutionContext,
  IParameterValidationResult,
  TToolExecutor,
  TToolEffectAdmission,
  TToolMetadata,
} from './tool';

export type { IToolFactory, IOpenAPIToolConfig } from './tool-integration';

// Per-role model routing contract (opaque-key role→fallback-chain map).
export type { IModelRef, TRoleModelMap } from './role-model';
export type { IModelFallbackNotice, TModelFallbackCallback } from './model-fallback';

// Interaction action contract + ask port — SSOT in agent-core so command and tool sources
// both reach it.
export type {
  IActionOption,
  IActionDefault,
  IActionRequest,
  TActionResponse,
  IUserInteraction,
} from './interaction';
export {
  confirmAction,
  selectAction,
  multiSelectAction,
  textAction,
  isConfirmed,
  CONFIRM_YES,
  CONFIRM_NO,
} from './interaction-builders';

export type {
  IEventService,
  IEventContext,
  IOwnerPathSegment,
  IBaseEventData,
  IExecutionEventData,
  IToolEventData,
  IAgentEventData,
  IEventServiceOwnerBinding,
  TEventListener,
} from './event-service';

// 🆕 Progress reporting interface exports
export type {
  IProgressReportingTool,
  IToolExecutionStep,
  TToolProgressCallback,
} from './progress-reporting';

export {
  isProgressReportingTool,
  getToolEstimatedDuration,
  getToolExecutionSteps,
  setToolProgressCallback,
} from './progress-reporting';

export type {
  TConversationContextMetadata,
  TToolExecutionParameters,
  TResponseMetadata,
  IToolExecutionRequest,
  IConversationContext,
  IConversationResponse,
  IStreamingChunk,
  IContextOptions,
  IConversationServiceOptions,
  IConversationService,
} from './service';

export type {
  IExecutor,
  IChatExecutionRequest,
  IStreamExecutionRequest,
  IExecutorChatResult,
  IExecutorStreamMessageEvent,
  IExecutorStreamTerminalEvent,
  TExecutorStreamEvent,
  ILocalExecutorConfig,
} from './executor';

export type {
  IEventHistoryModule,
  IEventHistoryRecord,
  IEventHistorySnapshot,
} from './history-module';

export type { ICacheKey, ICacheEntry, ICacheStorage, ICacheStats, ICacheOptions } from './cache';

export type { ISpinner, ITerminalOutput } from './terminal-output';

export type { ISession } from './session';

export type { IDirent, IStats, IFileSystem, IFileSystemAsync, TFileEncoding } from './file-system';
export type { ICredentialKey, ICredentialStore } from './credential-store';
export type {
  IArtifactContext,
  IArtifactSealer,
  TArtifactKind,
  TArtifactSealing,
} from './artifact-sealer';
export { ARTIFACT_KEY_REUSE } from './artifact-sealer';
export type {
  IProcessIdentity,
  IProcessMarkerAcquireOptions,
  IProcessMarkerHandle,
  IProcessMarkerHolder,
  IProcessMarkerRemoveOptions,
  IProcessMarkers,
  TProcessMarkerAcquireResult,
  TProcessMarkerGuardResult,
  TProcessMarkerJoinResult,
  TProcessMarkerRemoveResult,
  TProcessMarkerState,
  TProcessOwnerLiveness,
} from './process-marker';
// The structured-output shape a session forwards into the agent config.
export type { IResponseFormatConfig } from './response-format';
