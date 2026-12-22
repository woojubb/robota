import type { ISessionPendingExecution } from './session-recovery-contracts.js';
/**
 * Interactive-session contracts — the minimal session surface, execution result,
 * event map, and persistence shapes consumed by transport adapters.
 *
 * SSOT for the session-facing contract types. The InteractiveSession runtime and the
 * session-store implementation live in agent-framework and import these declarations.
 */

import type { ISessionLoopState } from './session-loop-contracts.js';
import type { ISystemPromptManifest } from './system-prompt-manifest.js';
import type {
  IMemoryEvent,
  IMemoryReference,
  IContextReferenceItem,
  ISkillActivationEvent,
} from './event-contracts.js';
import type {
  ISessionAgentJobs,
  ISessionBackgroundGroups,
  ISessionBackgroundTasks,
  ISessionCommands,
  ISessionStatusRead,
  ISessionRuntimeTools,
  ISessionToolAppViews,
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
  ISessionQueueInspection,
  ISessionSelfPacedLoopControl,
  ISessionTurnControl,
  ISessionTurnSubmission,
  ISessionWorkspaceLocation,
} from './session-capability-contracts.js';
import type { IActiveBranchPointer, IGoalState, IPlanArtifact } from './session-event-map.js';
import type { IHistoryEntry, IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';
import type { IBackgroundTaskState, TBackgroundTaskEvent } from '../execution/index';
import type { IBackgroundJobGroupState, TBackgroundJobGroupEvent } from '../execution/index';

export type {
  ISessionAgentJobs,
  ISessionBackgroundGroups,
  ISessionBackgroundTasks,
  ISessionCapabilityMap,
  ISessionCommands,
  ISessionStatusRead,
  ISessionStatusSnapshot,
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
} from './session-capability-contracts.js';

export type { IToolSummary } from './tool-summary-types.js';

// A submission's identity, its ORIGIN and the ways it can end live there.
export type {
  IExecutionResult,
  ITurnHandle,
  ITurnNotRunError,
  TTurnNotRunReason,
  TTurnSource,
} from './turn-contracts.js';

// Split into `session-event-map.ts` (permission/ask/prompt vocabulary, goal state, plan artifact,
// and `IInteractiveSessionEvents` itself): several of these are consumed by
// `session-capability-contracts.ts`, which this file itself imports from, and declaring them here
// created an import cycle. Re-exported so every existing import of these names keeps working.
export type {
  TPermissionResultValue,
  IDiffLine,
  IToolState,
  IToolAppViewRef,
  IHistoryDisplaySegment,
  TInteractivePermissionHandler,
  IPermissionRequestEvent,
  IBackgroundAgentPermissionRequester,
  TPermissionRequester,
  IAskRequestEvent,
  IPromptResolvedEvent,
  IContextFileRefreshedEvent,
  IBranchEvent,
  IActiveBranchPointer,
  IInteractiveSessionEvents,
  TInteractiveEventName,
  TGoalStatus,
  TGoalStopReason,
  IGoalCheckResult,
  IGoalProgressEntry,
  IGoalRequirements,
  IGoalSource,
  IGoalState,
  IGoalVerification,
  IGoalEvent,
  TPlanStepStatus,
  IPlanStep,
  TPlanPhase,
  IPlanArtifact,
  IModelCatalogEntry,
  IModelListGroup,
  IModelListSnapshot,
} from './session-event-map.js';

/** Aggregate session interface composed from its named capability ports. */
export interface IInteractiveSession
  extends
    ISessionLifecycle,
    ISessionTurnSubmission,
    ISessionTurnControl,
    ISessionGoal,
    ISessionExecutionState,
    ISessionDriverAttribution,
    ISessionConversationRead,
    ISessionIdentity,
    ISessionWorkspaceLocation,
    ISessionCommands,
    ISessionStatusRead,
    ISessionRuntimeTools,
    ISessionToolAppViews,
    ISessionEvents,
    ISessionPromptResolution,
    ISessionBackgroundTasks,
    ISessionBackgroundGroups,
    ISessionExecutionWorkspace,
    ISessionExecutionDetail,
    ISessionSelfPacedLoopControl,
    ISessionAgentJobs,
    Partial<ISessionQueueInspection> {}

/** Persisted record for a resumable interactive session. */
export interface IInteractiveSessionRecord {
  id: string;
  name?: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  messages: TUniversalMessage[];
  pendingExecution?: ISessionPendingExecution;
  history?: IHistoryEntry[];
  systemPrompt?: string;
  /** The sections `systemPrompt` was composed from; absent when the prompt was not composed from sections. */
  systemPromptManifest?: ISystemPromptManifest;
  toolSchemas?: IToolSchema[];
  backgroundTasks?: IBackgroundTaskState[];
  backgroundTaskEvents?: TBackgroundTaskEvent[];
  backgroundJobGroups?: IBackgroundJobGroupState[];
  backgroundJobGroupEvents?: TBackgroundJobGroupEvent[];
  sessionLoops?: ISessionLoopState[];
  skillActivationEvents?: ISkillActivationEvent[];
  memoryEvents?: IMemoryEvent[];
  usedMemoryReferences?: IMemoryReference[];
  contextReferences?: IContextReferenceItem[];
  sandboxSnapshotId?: string;
  /** In-flight autonomous goal, persisted so it survives resume. */
  goal?: IGoalState;
  /** In-flight plan artifact, persisted so it survives resume. */
  plan?: IPlanArtifact;
  /** Active checkpoint branch pointer, persisted so a branch survives resume. */
  activeBranch?: IActiveBranchPointer;
}

// The persistence port and its load-outcome vocabulary live in `session-store-contracts.ts`:
// they are one subject.
