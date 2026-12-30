// @robota-sdk/agent-interface/session
//
// The session, interaction, event, driver, turn and compaction contract families.
//
// LAYER 1. Unlike the layer-0 subpaths, this one COMPOSES rather than sits at the bottom: it names
// execution, command and analytics contracts and imports those subpaths downward. Nothing at
// layer 0 names a type from here.

export type { IOwnerSessionDirectory, TOwnerSessionQuestion } from './owner-session-directory.js';

// ── Context-compaction contracts ────────────
export type { TCompactTrigger, ICompactEvent } from './compact-contracts.js';
export type {
  IResumableSessionSummary,
  ISessionDirectory,
  ISessionListing,
  ISessionListingEntry,
  ISessionSwitchedEvent,
} from './session-summary-contracts.js';
export type {
  ISessionBinder,
  ISessionBinding,
  ISessionChangeRefusal,
  ISessionDeleteRefusal,
  TSessionBindingRole,
  TSessionChangeRefusalCode,
  TSessionDeleteRefusalCode,
} from './session-binding-contracts.js';
export {
  isSessionChangeRefusal,
  isSessionDeleteRefusal,
  SESSION_CHANGE_REFUSAL_CODES,
  SESSION_DELETE_REFUSAL_CODES,
} from './session-binding-contracts.js';
export type {
  ISessionLoopState,
  TSessionLoopPhase,
  TWaitingLoopStopOutcome,
} from './session-loop-contracts.js';
// The Project panel's read contracts (git status, one file's diff, project memory). Not
// part of `IInteractiveSession`'s composed aggregate below (see `ISessionProjectRead`'s own doc
// comment).
export type {
  IProjectStatusFile,
  TProjectDiffRead,
  TProjectFileStatus,
  TProjectMemoryRead,
  TProjectStatusRead,
} from './session-project-contracts.js';
export type { ISessionProjectRead, ISessionQueueInspection } from './session-capability-contracts.js';
// ── Interactive-session contracts ────────────────────────────
export type {
  IInteractiveSession,
  IInteractiveSessionEvents,
  ISessionAgentJobs,
  ISessionBackgroundGroups,
  ISessionBackgroundTasks,
  ISessionCapabilityMap,
  ISessionCommands,
  ISessionStatusRead,
  ISessionStatusSnapshot,
  IModelCatalogEntry,
  IModelListGroup,
  IModelListSnapshot,
  ISessionRuntimeTools,
  ISessionToolAppViews,
  IRuntimeToolInvokeOptions,
  ISessionConversationRead,
  ISessionDriverAttribution,
  ISessionEvents,
  ISessionExecutionDetail,
  ISessionExecutionState,
  ISessionExecutionWorkspace,
  ISessionGoal,
  ISessionIdentity,
  ISessionLifecycle,
  ISessionPromptResolution,
  ISessionSelfPacedLoopControl,
  ISessionTurnControl,
  ISessionTurnSubmission,
  ISessionWorkspaceLocation,
  TInteractiveEventName,
  TTurnSource,
  IExecutionResult,
  ITurnHandle,
  ITurnNotRunError,
  TTurnNotRunReason,
  IToolState,
  IToolAppViewRef,
  IDiffLine,
  IHistoryDisplaySegment,
  IToolSummary,
  TPermissionResultValue,
  TInteractivePermissionHandler,
  IPermissionRequestEvent,
  IBackgroundAgentPermissionRequester,
  TPermissionRequester,
  IAskRequestEvent,
  IPromptResolvedEvent,
  IContextFileRefreshedEvent,
  IInteractiveSessionRecord,
  IBranchEvent,
  IActiveBranchPointer,
  IGoalState,
  IGoalEvent,
  IGoalCheckResult,
  IGoalProgressEntry,
  IGoalRequirements,
  IGoalSource,
  IGoalVerification,
  TGoalStatus,
  TGoalStopReason,
  IPlanStep,
  TPlanStepStatus,
  TPlanPhase,
  IPlanArtifact,
} from './session-contracts.js';
export type {
  IInteractiveSessionStore,
  ISessionAuthorship,
  ISessionClaim,
  ISessionClaimOptions,
  ISessionExportOptions,
  ISessionLease,
  ISessionListEntry,
  ISessionLoadOptions,
  ISessionRecordDecodeIssue,
  ISessionSaveOptions,
  TSessionRestoreCommitOutcome,
  ISessionStoreScan,
  TSessionAdoptResult,
  TSessionLoadOutcome,
  TSessionLockedReason,
  TSessionProvenance,
} from './session-store-contracts.js';
export type { TSessionAuthorship } from './session-authorship-contracts.js';
export type {
  ISystemPromptManifest,
  ISystemPromptManifestSection,
} from './system-prompt-manifest.js';
export { SESSION_CAPABILITY_MEMBER_KEYS } from './session-capability-contracts.js';
export type {
  ISessionCapabilityHost,
  TSessionCapabilityHost,
  TSessionCapabilityReadResult,
} from './session-capability-contracts.js';
// ── Prompt history ────────────────────────────
export type {
  IPromptHistoryBlock,
  IPromptHistoryEntry,
  IPromptHistoryReadOptions,
  IPromptHistorySource,
  IPromptHistoryWriter,
} from './prompt-history-contracts.js';
// ── Driver identity + driver-routed event contracts ─────────
// Co-drive driver-id constants (values, not types).
export { OWNER_DRIVER_ID, AGENT_DRIVER_ID } from './driver-contracts.js';
export {
  TEXT_ATTACHMENT_LIMITS,
  isAttachmentText,
  validAttachmentName,
} from './text-attachments.js';
export type { ITextAttachment } from './text-attachments.js';
export type {
  TDriverId,
  ISubmitOptions,
  IPeerTurnContext,
  IUiIntentEvent,
  ISessionRenamedEvent,
} from './driver-contracts.js';
// ── Interaction-channel contracts ────────────────────────────
export type {
  IInteractionChannel,
  IAgentDriver,
  IToolCallObservation,
  ITerminalHandoff,
  InteractionEvent,
  ICommandInfo,
} from './interaction-contracts.js';
export {
  readAssistantReplies,
  readLastAssistantText,
  readToolCalls,
  readErrors,
} from './interaction-contracts.js';
export { isTurnNotRunError } from './turn-contracts.js';
// ── Session-event payload contracts ──────────────────────────
export type {
  ISkillActivationEvent,
  TSkillActivationSource,
  TSkillActivationInvocation,
  TSkillActivationMode,
  TSkillActivationStatus,
  IMemoryEvent,
  IMemoryReference,
  TMemoryType,
  IPromptFileReferenceRecord,
  TPromptFileReferenceReason,
  IContextReferenceItem,
  TContextReferenceLoadType,
  TContextReferenceStatus,
} from './event-contracts.js';
export type { IPlanApprovalEvent } from './session-event-map.js';
// ── Settings-screen contracts ────────────────────
export type {
  ISettingsChoice,
  ISettingsLanguageSection,
  ISettingsMcpSection,
  ISettingsMcpServer,
  ISettingsOutputStyleSection,
  ISettingsPermissionModeSection,
  ISettingsPermissionRule,
  ISettingsPlugin,
  ISettingsPluginsSection,
  ISettingsPresetSection,
  ISettingsProviderProfile,
  ISettingsProvidersSection,
  ISettingsSandboxSection,
  ISettingsSnapshot,
  TSettingsPatch,
} from './settings-contracts.js';

export type {
  ISessionPendingExecution,
  ISessionConversationSnapshot,
} from './session-recovery-contracts.js';

export { SESSION_ERROR_CODES, type TSessionErrorCode } from './session-error-codes.js';
