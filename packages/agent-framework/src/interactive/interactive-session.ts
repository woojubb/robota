import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';
import type { ICommandProductVocabulary } from '../command-api/host-context-types.js';
import type { IAIProvider, TExecutionProvider } from '@robota-sdk/agent-core';
import {
  basenamePath,
  createSystemMessage,
  messageToHistoryEntry,
  isManagedRunProvider,
  ExecutionRecoveryError,
  modelStepProvider,
  randomId,
  utf8ByteLength,
} from '@robota-sdk/agent-core';
import { isTurnNotRunError, OWNER_DRIVER_ID } from '@robota-sdk/agent-interface/session';
import { SessionBusyError, loadSessionForUpdate } from '@robota-sdk/agent-session';

import { requireFrameworkHost } from '../host/require-framework-host.js';
import { SessionBackgroundTaskTracker } from './interactive-session-background-tracker.js';
import { InteractiveSessionBase } from './interactive-session-base.js';
import { SessionExecutionController } from './interactive-session-execution-controller.js';
import { sideCallUsageEntries } from './side-call-usage.js';
import { writeForkedSessionRecord } from './interactive-session-fork-record.js';
import { runSkillInFork } from './interactive-session-fork.js';
import {
  buildWorkspaceMoveNotice,
  prepareWorkspaceMove,
} from './interactive-session-workspace-move.js';
import { SessionHistoryTracker } from './interactive-session-history-tracker.js';
import {
  applyCommandHostActions,
  emitUiIntentEvents,
  resolveUiIntentRequester,
} from './interactive-session-host-actions.js';
import { initializeInteractiveSessionAsync } from './interactive-session-init.js';
import { createRefusedSaveReporter, persistSession } from './interactive-session-persistence.js';
import { createPromptHistoryRecorder } from './interactive-session-prompt-history.js';
import { createProjectPermissionPersistence } from './project-permission-persistence.js';
import { resolveUserSettingsProviderSwitchAsync } from './interactive-session-provider-switch.js';
import {
  ProviderConfigError,
  readMergedProviderSettings,
} from '../command-api/provider/provider-factory.js';
import { buildModelListSnapshot } from '../command-api/provider/provider-model-catalog.js';
import { FallbackProvider } from '../routing/fallback-provider.js';
import { applyModelFallback } from '../routing/model-fallback-chain.js';
import { persistSessionRename } from './interactive-session-rename.js';
import { redactSessionContent } from './session-record-redaction.js';
import { loadSessionRecord, resumeRefusal } from './interactive-session-restore.js';
import { SessionRecordClaim } from './session-record-claim.js';
import { resolveSessionWorkspaceCwd } from './session-workspace-cwd.js';
import { isSessionAuthorshipRefusedError } from './session-authorship-gate.js';
import { InteractiveSessionRuntimeTools } from './interactive-session-runtime-tools.js';
import { SessionSkillRouter } from './interactive-session-skill-router.js';
import { loadSessionPluginSkills, requireSessionPluginFiles } from './session-plugin-skills.js';
import { SessionTerminalHandoffGate } from './interactive-session-terminal-handoff.js';
import { SessionTurnMemory } from './interactive-session-turn-memory.js';
import { ExternalEventIngress } from './external-event-ingress.js';
import type { ICommand } from '../command-api/types.js';
import type { TTextRedactor } from './session-record-redaction.js';
import type { ExternalEventGrantHistory } from './external-event-ingress.js';
import type { IExecutionSelfPacedLoopSummary } from '../background-tasks/index.js';
import { PeerTurnRateLimiter } from './peer-turn-rate-limit.js';
import { DurableSessionLoopStore } from './session-loop-durable-store.js';
import { extractSelfPacedLoopDecision } from './session-loop-decision-tool.js';
import {
  claimSelfPacedLoopWake,
  createSelfPacedLoopState,
  finishSelfPacedLoopTurn,
  markSelfPacedLoopRunning,
  recoverSelfPacedLoopState,
  stopSelfPacedLoopState,
} from './session-loop-transitions.js';
import {
  StoppedWakeSubmissionError,
  publicTurnOptions,
  submitNewTurn,
} from './interactive-session-turn-submission.js';
import {
  sessionLoopBlockReason,
  sessionLoopExpiry,
  sessionLoopFirstWakeEligibility,
  validatedSessionLoopExpiry,
} from './session-loop-lifecycle.js';
import { HeldStarts, SESSION_PAUSED_MESSAGE, onceReleased } from './session-activity.js';
import { SessionPromptRegistry } from './session-prompt-registry.js';
import { SessionAutoNaming } from './session-auto-naming.js';
import { isLoopStopVerb } from './session-loop-stop-verb.js';
import { SessionStatusPush, STATUS_CHANGING_EVENTS } from './session-status-push.js';
import { stopWaitingSelfPacedLoop } from './session-waiting-loop.js';
import { retrieveSessionBackgroundTaskManager } from '../background-tasks/session-background-store.js';
import { formatOrgPolicyViolationMessage } from '../command-api/org-policy/org-policy-format.js';
import {
  GoalController,
  buildGoalContinuationPrompt,
  commitStartProblem,
  formatGoalVerification,
  isGoalCancelVerb,
  verifyGoal,
} from '../goal/index.js';
import { createUserInteractionPort } from '../interaction/user-interaction-port.js';
import { PlanController } from '../plan/index.js';
import { retrieveAgentToolDeps } from '../tools/agent-tool.js';
import { createModelCommandToolProjection } from '../tools/model-command-tool-projection.js';
import { humanizeApiError } from '../utils/error-humanizer.js';
import {
  WorkspaceAuthorityRequiredError,
  createRestrictedWorkspaceProjectAccess,
} from '../workspace-trust/index.js';
import { readProjectGitDiff, readProjectGitStatus } from '../git/index.js';

import type { IFrameworkHost } from '../host/framework-host.js';
import type { IInteractiveSession } from './i-interactive-session.js';
import type {
  IExternalEventSource,
  IExternalEventSourceOptions,
} from './external-event-ingress.js';
import type { IQueuedInput, ITurnOptions } from './interactive-session-execution-controller.js';
import type { ICreatedInteractiveSession } from './interactive-session-init.js';
import type {
  TExternalEventVerifierFactory,
  TInteractiveSessionOptions,
  IInteractiveSessionStandardOptions,
} from './interactive-session-options.js';
import type { ISessionActivity } from './session-activity.js';
import type { IInteractiveSessionStore, TSessionLoadOutcome } from './session-store-types.js';
import type {
  ISaveRefusalReporter,
  ISessionStateForSave,
} from './interactive-session-persistence.js';
import type {
  TInteractiveEventName,
  IInteractiveSessionEvents,
  IExecutionResult,
} from './types.js';
import type { TLivePromptOverrides } from '../assembly/create-session-runtime.js';
import type { ICommandHostContext } from '../command-api/index.js';
import type { IFallbackProviderOptions } from '../routing/fallback-provider.js';
import type { IOrgPolicy } from '../command-api/org-policy/org-policy-types.js';
import type { TProviderEnvironment } from '../command-api/provider/provider-environment.js';
import type {
  IAgentJobHostContext,
  ICommandResult,
  IUnknownCommandModuleName,
  TAutoCompactThresholdSource,
  TAutoCompactThreshold,
  TCommandInvocationSource,
  TCommandSurfaceLocality,
} from '../commands/index.js';
import type { IContextFileEntry } from '../context/context-file-tracker.js';
import type { IHostSettingsSource } from '../config/settings-source.js';
import type { IOutputStylePrompt } from '../context/output-style-prompt.js';
import type { IGoalCheckPort, IGoalStartOptions, TGoalDecision } from '../goal/index.js';
import type { IAutomaticMemoryConfig } from '../memory/automatic-memory-types.js';
import type { IMemoryStore, IPerTurnRecallConfig } from '../memory/types.js';
import type { IProviderErrorGuidance } from '../utils/error-humanizer.js';
import type { IWorkspacePolicy, TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type {
  TUniversalMessage,
  TProviderCallObservation,
  TSessionEndReason,
  TProviderDefinition,
  IUserInteraction,
  TActionResponse,
  IToolAppView,
  IToolSchema,
  IToolExecutionResult,
  TToolArgs,
  TToolParameters,
} from '@robota-sdk/agent-core';
import type { ISession } from '@robota-sdk/agent-core';
import type { IBackgroundTaskManager } from '@robota-sdk/agent-executor';
import type {
  IBackgroundTaskState,
  IExecutionPendingRequest,
} from '@robota-sdk/agent-interface/execution';
import type {
  IGoalRequirements,
  IGoalState,
  IRuntimeToolInvokeOptions,
  ITurnHandle,
  IPlanArtifact,
  ISubmitOptions,
  TDriverId,
  TPermissionResultValue,
  ISessionLoopState,
  ISessionProjectRead,
  ISessionStatusSnapshot,
  IModelListSnapshot,
  TProjectDiffRead,
  TProjectMemoryRead,
  ISystemPromptManifest,
  TProjectStatusRead,
  TWaitingLoopStopOutcome,
} from '@robota-sdk/agent-interface/session';
import type { ITransportAdapter } from '@robota-sdk/agent-interface/transport';
import type {
  IAbandonedExecutions,
  IExecutionJournalStore,
  IPermissionAskContext,
  Session,
} from '@robota-sdk/agent-session';
import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type { IWorkspaceMoveInstructions } from './interactive-session-workspace-move.js';
export type { TInteractiveSessionOptions } from './interactive-session-options.js';

export interface IInteractiveSessionShutdownOptions {
  reason?: TSessionEndReason;
  message?: string;
}

/** Fail-closed last resort for a parked prompt whose subscribed surface disappeared. */
const PROMPT_BACKSTOP_MS = 30 * 60 * 1000;
/** How often a start the host's admission refused asks again. */
const HELD_START_RETRY_MS = 1_000;

export class InteractiveSession
  extends InteractiveSessionBase
  implements
    ISession,
    IAgentJobHostContext,
    IInteractiveSession,
    ICommandHostContext,
    ISessionProjectRead
{
  private readonly commandProductVocabulary?: ICommandProductVocabulary;
  getCommandProductVocabulary(): ICommandProductVocabulary | undefined {
    return this.commandProductVocabulary;
  }

  private session: Session | null = null;
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  /** Why initialization failed, so a readiness probe reports the cause instead of "not yet". */
  private initFailure: Error | undefined;
  private sessionStore?: IInteractiveSessionStore;
  /** Host admission every start of model work passes through; absent, nothing is gated. */
  private readonly sessionActivity: ISessionActivity | undefined;
  /** Autonomous starts the admission refused, waiting for it to reopen. */
  private readonly heldStarts = new HeldStarts(HELD_START_RETRY_MS);
  private readonly sessionLoopsDisabled: boolean;
  private readonly selfPacedLoops: DurableSessionLoopStore;
  private readonly selfPacedTimerIds = new Map<string, string>();
  private readonly selfPacedWakeClaims = new Set<string>();
  /** Do not let best-effort event snapshots publish a loop before its strict creation write. */
  private readonly pendingLoopCreations = new Set<string>();
  /** Persist a loop stop before cancelling its timer so resume cannot re-arm a stale snapshot. */
  private readonly pendingLoopStops = new Set<string>();
  private sessionName?: string;
  /**
   * The working directory and the project-access decision, as ONE value fixed for the life
   * of this session and handed by reference to everything that needs either. Two separately copied
   * fields are how a lazy operation could end up holding a different answer from the session. A move to another directory is a new session (`/cd`), never a
   * mutation of this one.
   */
  private readonly workspace: IWorkspacePolicy;
  /** A `/cd` was handed to the host; this session is ending. */
  private workspaceMovePending = false;
  private pendingRestoreMessages: TUniversalMessage[] | null = null;
  private pendingRestoreConversation: ISessionConversationSnapshot | null = null;
  private pendingManagedRestoreOwner?: Pick<ISessionConversationSnapshot, 'id' | 'cwd'>;
  /** The resumed record's assembled prompt, applied when this session is a fork. */
  private restoredSystemPrompt?: string;
  private restoredSystemPromptManifest?: ISystemPromptManifest;
  private resumeSessionId?: string;
  /**
   * Whether THIS session was started as a copy of the record it resumed (`--fork-session`), rather
   * than as a continuation of it. Named for the property it holds, not for the flag that sets it:
   * the class has a `forkSession()` member — the in-session fork the command host calls —
   * and one identifier cannot be both a boolean about the past and the verb that makes a new copy.
   */
  private startedAsFork: boolean;
  private autoCompactThresholdSource: TAutoCompactThresholdSource = 'default';
  private readonly runtimeTools = new InteractiveSessionRuntimeTools({
    controller: () => this.execCtrl,
    ensureInitialized: () => this.ensureInitialized(),
    session: () => this.getSessionOrThrow(),
    resumeQueuedTurn: (entry) => this.resumeQueuedTurn(entry),
  });
  private shutdownPromise: Promise<void> | null = null;
  private restoredOwnershipLost = false;
  private externalEventIngress?: ExternalEventIngress;
  private readonly peerTurnRate = new PeerTurnRateLimiter();
  private readonly sandboxClient?: ISandboxClient;
  private readonly commandHookShell?: string;
  // The durable-memory port for this session — the store the surface injected (absent: getMemoryStore()
  // throws). Exposed to the `/memory` command host context via getMemoryStore() so command reads/writes
  // hit the SAME store as startup + capture.
  private injectedMemoryStore?: IMemoryStore;
  /** The host's own observer of every settled provider call (see the session options). */
  private hostProviderCall?: (observation: TProviderCallObservation) => void;
  private readonly startupMemoryEnabled: boolean;
  // Optional post-turn auto-capture policy (surface-supplied); absent ⇒ capture OFF.
  private readonly automaticMemory?: IAutomaticMemoryConfig;
  // Optional per-turn recall policy (surface-supplied); absent ⇒ recall OFF.
  private readonly recallMemory?: IPerTurnRecallConfig;
  /** The capture + recall hooks over the one shared memory store. */
  private readonly turnMemory: SessionTurnMemory;
  private sandboxSnapshotId?: string;
  private agentsFileEntries: IContextFileEntry[] = [];
  private projectNotesFileEntries: IContextFileEntry[] = [];
  private rebuildSystemMessage: ICreatedInteractiveSession['rebuildSystemMessage'] | null = null;
  private providerDefinitions: readonly TProviderDefinition[] = [];
  private readonly providerEnvironment?: TProviderEnvironment;
  private readonly resolveProviderCredential?: IInteractiveSessionStandardOptions['resolveProviderCredential'];
  private activeOutputStyleId = 'default';
  private orgPolicy: IOrgPolicy | null = null;
  /** See the option doc comment on `IInteractiveSessionStandardOptions.setupRequired`. */
  private setupRequired = false;
  /** The model fallback chain the session started with, re-read for each primary a switch picks. */
  private modelFallback?: {
    entries: readonly string[];
    options: Readonly<IFallbackProviderOptions>;
  };
  /** The platform this session runs on; see `IFrameworkHost`. */
  private readonly frameworkHost: IFrameworkHost;
  protected readonly bgTracker: SessionBackgroundTaskTracker;
  protected readonly histTracker: SessionHistoryTracker;
  protected readonly skillRouter: SessionSkillRouter;
  /** The skills and commands of the bundle plugins this session loaded when it was built. */
  private pluginSkills: readonly ICommand[];
  private readonly loadPluginSkills: () => readonly ICommand[];
  protected readonly execCtrl: SessionExecutionController;
  private readonly stoppedWakeTaskIds = new Set<string>();
  private readonly sessionLoopExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Autonomous objective-pursuit controller (inert until a goal is set). */
  private readonly goalController = new GoalController();
  /** Plan-mode phase controller (inert until a plan is started). */
  private readonly planController = new PlanController();
  /** A goal that had already ended in the record this session resumed. */
  private endedBeforeResume: IGoalState | null = null;
  /** Stops the goal's checks while they run; set only then. */
  private goalChecksAbort: AbortController | undefined;
  /** Exclusivity + fast-fail over the transport-provided handoff capability. */
  private readonly terminalHandoffGate: SessionTerminalHandoffGate;
  private readonly externalEventVerifierFactory?: TExternalEventVerifierFactory;
  private readonly externalEventGrantHistory?: ExternalEventGrantHistory;
  /**
   * The framework's event-emitting "ask the user" default (never undefined). It emits
   * `ask_request` and parks the answer in {@link promptRegistry}. `getUserInteraction()` gates the
   * COMMAND port on the live `ask_request` listener count (D4a) so the headless `undefined`
   * "no-human ⇒ proceed" contract survives; the TOOL seam gets this default always-present.
   */
  private readonly askHandler: IUserInteraction['ask'];
  /** Transport-neutral pending permission/ask registry (parking + fail-closed + drain). */
  private readonly promptRegistry: SessionPromptRegistry;
  private readonly providerErrorGuidance?: IProviderErrorGuidance;
  /** Where this session's managed turns are journaled; absent for a host that runs none. */
  private readonly executionJournals?: IExecutionJournalStore;
  /** The model-step provider for the host's own side requests (titles), when one was configured. */
  private readonly helperProvider?: IAIProvider;
  private readonly promptFileReferenceTag?: string;
  private readonly resolveDefaultLoopPrompt?: () => string;
  private readonly userSettingsSources: readonly IHostSettingsSource[];
  private readonly statusPush: SessionStatusPush;
  /** A refused save is said once, through the out-of-turn error path, unless the claim says it. */
  private readonly refusedSaves = createRefusedSaveReporter((error) =>
    this.reportBackgroundError(error, 'persistence'),
  );
  /** Every refused and accepted save reaches the claim first, which decides what the session may still do. */
  private readonly reportRefusedSave: ISaveRefusalReporter = {
    refused: (error) => {
      if (this.recordClaim?.refused(error) !== true) this.refusedSaves.refused(error);
    },
    saved: (sessionId) => {
      this.recordClaim?.saved(sessionId);
      this.refusedSaves.saved(sessionId);
    },
  };
  /**
   * The claim on the record this session runs (`undefined` for a session that persists nothing): every
   * save of its id carries it, it says whether the session may still save and act on its own, and it
   * ends on every way out of the session.
   */
  private readonly recordClaim?: SessionRecordClaim;
  private pendingAcceptedAdmission: { readonly signal: AbortSignal; readonly onAbort: () => void } | undefined;
  private discardedAcceptedAdmission = false;

  constructor(options: TInteractiveSessionOptions) {
    super();
    // A managed provider runs the whole turn itself, so its journal is the only proof of what a turn
    // did once the process is gone: it is refused here, not at its first turn.
    if (
      !('session' in options && options.session) &&
      options.provider !== undefined &&
      isManagedRunProvider(options.provider) &&
      options.execution?.journals === undefined
    )
      throw new Error(
        'A managed provider needs `execution.journals`: its turns are recorded in durable journals and it cannot run without them.',
      );
    this.sessionActivity = options.sessionActivity;
    const host = requireFrameworkHost(options.host, 'InteractiveSession');
    this.frameworkHost = host;
    // The session's own environment snapshot wins; without one the host's environment answers.
    this.providerEnvironment =
      ('environment' in options ? options.environment : undefined) ?? host.env;
    if ('pluginDirectories' in options && options.pluginDirectories !== undefined) {
      requireSessionPluginFiles(host.files?.sync);
    }
    this.resolveProviderCredential =
      'resolveProviderCredential' in options ? options.resolveProviderCredential : undefined;
    this.commandProductVocabulary =
      options.commandProductVocabulary === undefined
        ? undefined
        : Object.freeze({ ...options.commandProductVocabulary });
    this.recordClaim = SessionRecordClaim.over(options.sessionStore, options.acceptedDigest, {
      snapshot: () =>
        this.session === null
          ? undefined
          : {
              session: this.session,
              state: this.stateForSave(false, undefined, this.selfPacedLoops.list()),
            },
      // The checkpoint the refused turn could not make, when no turn runs; a running turn's own save.
      retrySave: () => {
        if (this.execCtrl.executing) this.persistCurrentSession();
        else this.session?.checkpoint();
      },
      report: (error) => this.reportBackgroundError(error, 'persistence'),
    });
    this.sessionStore = this.recordClaim?.store;
    this.selfPacedLoops = new DurableSessionLoopStore([], {
      persist: (candidate) => this.persistCurrentSession(true, undefined, candidate),
      readCommitted: () => {
        const id = this.session?.getSessionId();
        if (!id || !this.sessionStore) return undefined;
        const outcome = loadSessionForUpdate(this.sessionStore, id);
        return outcome.status === 'valid'
          ? (outcome.record.sessionLoops ?? [])
          : outcome.status === 'missing'
            ? []
            : undefined;
      },
    });
    this.providerErrorGuidance = options.providerErrorGuidance;
    this.executionJournals = options.execution?.journals;
    this.helperProvider = options.execution?.helperProvider;
    this.promptFileReferenceTag = options.promptFileReferenceTag;
    this.resolveDefaultLoopPrompt = options.resolveDefaultLoopPrompt;
    this.userSettingsSources = options.userSettingsSources ?? [];
    this.sessionLoopsDisabled = options.disableSessionLoops ?? false;
    const projectAccess =
      options.projectAccess ?? createRestrictedWorkspaceProjectAccess('identity-unavailable');
    this.workspace = Object.freeze({
      cwd: resolveSessionWorkspaceCwd(
        ('cwd' in options ? options.cwd : undefined) ?? '',
        projectAccess,
        host,
      ),
      projectAccess,
    });
    this.sessionName = options.sessionName;
    if ('outputStyle' in options && options.outputStyle !== undefined) {
      this.activeOutputStyleId = options.outputStyle.id;
    }
    this.terminalHandoffGate = new SessionTerminalHandoffGate(options.terminalHandoff);
    this.externalEventVerifierFactory = options.externalEventVerifierFactory;
    this.externalEventGrantHistory = options.externalEventGrantHistory;

    // The framework owns one event-emitting prompt registry. Attached surfaces subscribe
    // to requests and answer through resolvePermission/resolveAsk; with none subscribed it fails closed.
    // A prompt parking or settling changes the main thread's normalized state, so the
    // workspace snapshot is re-emitted right after each prompt event (`park` precedes the emit).
    this.promptRegistry = new SessionPromptRegistry({
      emitPermissionRequest: (event) => {
        this.emit('permission_request', event);
        this.execCtrl.emitExecutionWorkspaceUpdated('main_thread');
      },
      emitAskRequest: (event) => {
        this.emit('ask_request', event);
        this.execCtrl.emitExecutionWorkspaceUpdated('main_thread');
      },
      emitPromptResolved: (event) => {
        this.emit('prompt_resolved', event);
        this.execCtrl.emitExecutionWorkspaceUpdated('main_thread');
      },
      countListeners: (event) => this.listeners.get(event)?.size ?? 0,
      // Stamp the active turn's driver as the prompt's requester (display-only attribution).
      getActiveDriverId: () => this.execCtrl.activeDriverId,
      // So an Edit/Write permission request can attach the same server-built diff preview
      // `tool_end` gets, and a Shell request can note its cwd only when it differs from this one.
      getCwd: () => this.getCwd(),
      files: options.host.files,
      backstopMs: PROMPT_BACKSTOP_MS,
    });
    this.askHandler = (request, options) => this.promptRegistry.requestAsk(request, options);

    this.resumeSessionId = options.resumeSessionId;
    this.startedAsFork = options.forkSession ?? false;
    this.sandboxClient = 'sandboxClient' in options ? options.sandboxClient : undefined;
    this.commandHookShell = 'commandHookShell' in options ? options.commandHookShell : undefined;
    this.injectedMemoryStore = 'memoryStore' in options ? options.memoryStore : undefined;
    this.hostProviderCall = options.onProviderCall;
    this.startupMemoryEnabled = !('bare' in options && options.bare === true);
    this.automaticMemory = 'automaticMemory' in options ? options.automaticMemory : undefined;
    this.recallMemory = 'recallMemory' in options ? options.recallMemory : undefined;
    const promptHistory = 'promptHistory' in options ? options.promptHistory : undefined;
    this.turnMemory = new SessionTurnMemory({
      automaticMemory: this.automaticMemory,
      recallMemory: this.recallMemory,
      getMemoryStore: () => this.getMemoryStore(),
      getSessionId: () => this.sessionId,
      recordUsedMemoryReferences: (references) =>
        this.histTracker.recordUsedMemoryReferences(references),
    });
    this.sandboxSnapshotId = 'sandboxSnapshotId' in options ? options.sandboxSnapshotId : undefined;
    const initCheckpointStore = options.editCheckpointStore ?? null;

    this.bgTracker = new SessionBackgroundTaskTracker(
      () => this.getBackgroundTaskManager(),
      (cause, entryId) => this.execCtrl.emitExecutionWorkspaceUpdated(cause, entryId),
      (event) => this.emit('background_task_event', event),
      (event) => this.emit('background_job_group_event', event),
      () => this.persistCurrentSession(),
      (instruction, taskId) => this.requestWakeup(instruction, taskId),
      (message) => this.histTracker.append(messageToHistoryEntry(createSystemMessage(message))),
      (entry) => this.histTracker.append(entry),
      this.sessionLoopsDisabled,
      (task) => this.armSessionLoopExpiry(task),
      options.observerFailureWarningCode,
      options.host.reportObserverFailure,
    );

    this.histTracker = new SessionHistoryTracker(
      this.workspace,
      () => this.getSessionOrThrow().getSessionId(),
      () => this.execCtrl.executing,
      () => this.persistCurrentSession(),
      (event) => this.emit('skill_activation', event),
      (event) => this.emit('memory_event', event),
      initCheckpointStore,
      (event) => this.emit('branch_event', event),
      options.host.supportsProjectMutation,
      () => this.invalidateManagedContinuationForWorkspaceChange(),
    );

    const commandModules = [...('commandModules' in options ? (options.commandModules ?? []) : [])];
    const commandHostAdapters =
      'commandHostAdapters' in options ? options.commandHostAdapters : undefined;
    const shellExec = 'shellExec' in options ? options.shellExec : undefined;
    const remoteCommandPolicy =
      'remoteCommandPolicy' in options ? options.remoteCommandPolicy : undefined;
    const contributionSources =
      'contributionSources' in options ? (options.contributionSources ?? []) : [];
    const skillRoots = 'skillRoots' in options ? (options.skillRoots ?? []) : [];

    // The same admitted snapshot feeds routing and the model's skill catalogue.
    this.loadPluginSkills = () =>
      loadSessionPluginSkills({
        ...('bare' in options ? { bare: options.bare } : {}),
        ...('projectAccess' in options ? { projectAccess: options.projectAccess } : {}),
        ...('pluginDirectories' in options ? { pluginDirectories: options.pluginDirectories } : {}),
        fs: host.files?.sync,
        ...('userSettingsSources' in options
          ? { userSettingsSources: options.userSettingsSources }
          : {}),
      });
    this.pluginSkills = this.loadPluginSkills();
    this.skillRouter = new SessionSkillRouter(
      commandModules,
      contributionSources,
      skillRoots,
      commandHostAdapters,
      // No cast — `implements ICommandHostContext` above makes this compiler-checked.
      () => this,
      () => this.session?.getSessionId() ?? '',
      (prompt, displayInput, rawInput, submitOptions) =>
        this.submit(prompt, displayInput, rawInput, submitOptions),
      (result) => this.execCtrl.applyForkSkillResult(result),
      (event, appendHistory) => this.histTracker.recordSkillActivationEvent(event, appendHistory),
      (content, forkOptions) => runSkillInFork(content, forkOptions, this.getSessionOrThrow()),
      (skill, args, displayInput, qualifiedName, invocation, signal) =>
        this.execCtrl.executeForkSkillCommand(
          skill,
          args,
          displayInput,
          qualifiedName,
          invocation,
          (entry) => this.resumeQueuedTurn(entry),
          signal,
        ),
      (execute) =>
        this.execCtrl.executeForegroundCommand(execute, (entry) => this.resumeQueuedTurn(entry)),
      options.host.createAsyncScope,
      shellExec,
      remoteCommandPolicy,
      this.pluginSkills,
      async (preparePrompt, displayInput, rawInput, originDriverId, signal) => {
        await this.submitNewTurn(displayInput ?? rawInput ?? '', displayInput, rawInput, {
          preparePrompt,
          ...(originDriverId !== undefined ? { driverId: originDriverId } : {}),
          ...(signal !== undefined ? { signal } : {}),
        });
      },
    );

    // Tool name -> source `/command` name, for the projected model-command tools this
    // session's descriptors would produce (`model-command-tool-projection.ts`). Computed here —
    // independently of whether `create-session.ts` actually registered those tools as callable —
    // because `tool_start` classification only needs the NAME MAP; a session with the projection
    // disabled simply never sees a `toolName` that matches one of these, so this is always safe.
    const modelCommandToolNames = createModelCommandToolProjection(
      this.skillRouter.commandExecutor.listModelInvocableCommands(),
      options.modelCommandToolPrefix,
    ).toolNameToCommandName;

    let autoNaming: SessionAutoNaming | undefined;
    this.execCtrl = new SessionExecutionController(this.histTracker, this.skillRouter, {
      providerErrorGuidance: this.providerErrorGuidance,
      promptFileReferenceTag: this.promptFileReferenceTag,
      getSession: () => this.session!,
      getSessionOrThrow: () => this.getSessionOrThrow(),
      getCwd: () => this.getCwd(),
      files: options.host.files,
      getProjectAccess: () => this.workspace.projectAccess,
      modelCommandToolNames,
      getContextState: () => this.getContextState(),
      getExecutionWorkspaceSnapshot: () => this.getExecutionWorkspaceSnapshot(),
      emit: (event, ...args) =>
        this.emit(
          event as TInteractiveEventName,
          ...(args as Parameters<IInteractiveSessionEvents[TInteractiveEventName]>),
        ),
      setAttachmentTitleInput: (input) => autoNaming?.setAttachmentTitleInput(input),
      persistSession: (strict) => this.persistCurrentSession(strict),
      checkpointHistory: () => {
        if (this.sessionStore) this.persistCurrentSession(true);
      },
      ...(options.livePromptTrace ? { livePromptTrace: options.livePromptTrace } : {}),
      onWakeTurnFinalizing: async (wakeTaskId, result, outcome, toolExecutions) => {
        await this.finalizeSelfPacedIteration(wakeTaskId, result, outcome, toolExecutions);
        return outcome === 'success' && result
          ? this.finalizeGoalIteration(wakeTaskId, result)
          : undefined;
      },
      // Adapter-gated — only wire capture when the surface supplied an `automaticMemory`
      // policy (absent ⇒ undefined ⇒ capture OFF, zero behavior change).
      ...(this.automaticMemory
        ? {
            captureMemory: (turn: { userMessage: string; assistantMessage: string }) =>
              this.turnMemory.capture(turn),
          }
        : {}),
      // Adapter-gated — only wire per-turn recall when the surface supplied a
      // `recallMemory` policy (absent ⇒ undefined ⇒ recall OFF, startup-only injection unchanged).
      ...(this.recallMemory
        ? { recallMemory: (query: string) => this.turnMemory.recall(query) }
        : {}),
      // Adapter-gated — only wire the prompt-history append when the surface supplied
      // a writer (absent ⇒ undefined ⇒ nothing is written).
      ...(promptHistory
        ? {
            recordPrompt: createPromptHistoryRecorder({
              ...promptHistory,
              getSessionId: () => this.sessionId,
              notify: (message) =>
                this.histTracker.append(messageToHistoryEntry(createSystemMessage(message))),
            }),
          }
        : {}),
    });

    if ('providerDefinitions' in options) {
      this.providerDefinitions =
        (options as IInteractiveSessionStandardOptions).providerDefinitions ?? [];
    }
    if ('orgPolicy' in options) {
      this.orgPolicy = (options as IInteractiveSessionStandardOptions).orgPolicy ?? null;
    }
    this.setupRequired = options.setupRequired ?? false;
    if ('provider' in options) {
      const provider = (options as IInteractiveSessionStandardOptions).provider;
      if (provider instanceof FallbackProvider && provider.chainOptions.entries !== undefined) {
        this.modelFallback = {
          entries: provider.chainOptions.entries,
          options: provider.chainOptions,
        };
      }
    }

    // Status pushes and self-naming are their own modules; the session only wires them.
    this.statusPush = new SessionStatusPush({
      read: () => (this.session ? this.getStatusSnapshot() : undefined),
      emit: (status) => this.emit('status_changed', status),
    });
    for (const event of STATUS_CHANGING_EVENTS) this.on(event, () => this.statusPush.push());
    if (options.autoName === true) {
      autoNaming = new SessionAutoNaming({
        on: (event, handler) => this.on(event, handler),
        getName: () => this.getName(),
        setName: (name) => this.setName(name),
        emitRenamed: (name) => this.emit('session_renamed', { name }),
        getProvider: () => this.session?.getExecutionProvider(),
        getHelperProvider: () => this.helperProvider,
        sideCall: (purpose, request) => this.getSessionOrThrow().sideCall(purpose, request),
        notify: (message) =>
          this.histTracker.append(messageToHistoryEntry(createSystemMessage(message))),
      });
    }

    // A revoked owner decision immediately gives up its claim, including while initialization waits.
    const admission = options.resumeAdmissionSignal;
    const cancelAdmission = (): void => {
      this.discardedAcceptedAdmission = true;
      this.execCtrl.shuttingDown = true;
      this.recordClaim?.discard();
    };
    if (admission !== undefined) this.pendingAcceptedAdmission = { signal: admission, onAbort: cancelAdmission };
    admission?.addEventListener('abort', cancelAdmission, { once: true });
    // A claim taken from here on is let go if the session never comes to exist.
    try {
      admission?.throwIfAborted();
      if (admission !== undefined && options.sessionStore?.supportsClaimDiscard !== true) {
        throw new Error('This session store cannot discard an abandoned owner decision.');
      }
      if (admission !== undefined && 'workspaceManifest' in options && options.workspaceManifest !== undefined) {
        throw new Error('This session uses a sandbox workspace that cannot be cancelled safely; review it in a local interactive terminal.');
      }
      const hasInjectedSession = this.configureInjectedSession(options);
      this.restoreSessionRecordIfNeeded(options);
      if (hasInjectedSession) this.recordClaim?.claimSession(this.session!.getSessionId());
      this.startAsyncInitializationIfNeeded(options, hasInjectedSession);
      if (this.initPromise !== null) void this.initPromise.catch(() => {
        admission?.removeEventListener('abort', cancelAdmission);
        this.pendingAcceptedAdmission = undefined;
      });
      // The baseline is the initialized session's status, so the first push is a real change.
      if (this.initialized) this.statusPush.prime();
      else
        void this.initPromise?.then(
          () => this.statusPush.prime(),
          () => undefined,
        );

      if (this.initialized && admission === undefined) {
        this.subscribeBackgroundTasks(this.session!);
        this.resumeSelfPacedLoops();
      }
      if (this.initialized && admission === undefined) this.persistCurrentSession();
      if (admission === undefined) this.resumeGoalIfActive();
    } catch (error) {
      admission?.removeEventListener('abort', cancelAdmission);
      if (admission === undefined) this.recordClaim?.end();
      else this.recordClaim?.discard();
      this.bgTracker.releaseTaskIdReservation();
      this.clearAutonomousTimers();
      throw error;
    }
  }

  protected getPendingRequest(): IExecutionPendingRequest | undefined {
    return this.promptRegistry.pending();
  }

  getProjectAccess(): TWorkspaceProjectAccess {
    return this.workspace.projectAccess;
  }

  protected getSessionReplayValidator(): IFrameworkHost['validateSessionReplayLog'] {
    return this.frameworkHost.validateSessionReplayLog;
  }

  private configureInjectedSession(options: TInteractiveSessionOptions): boolean {
    if (!('session' in options && options.session)) return false;
    this.session = options.session;
    this.autoCompactThresholdSource = 'session';
    this.initialized = true;
    return true;
  }

  private subscribeBackgroundTasks(session: Session): void {
    this.bgTracker.subscribe(session, {
      ownsRecord: this.recordClaim !== undefined,
      canRun: () =>
        this.session === session &&
        !this.execCtrl.shuttingDown &&
        (this.recordClaim === undefined || this.recordClaim.holdsWriter(session.getSessionId())),
      canCommit: () =>
        typeof this.sessionStore?.saveRestoreTransaction === 'function' &&
        this.session === session &&
        !this.execCtrl.shuttingDown &&
        this.recordClaim?.holdsWriter(session.getSessionId()) === true,
      commit: () => this.persistCurrentSession(true, undefined, undefined, true),
      onLoss: () => this.loseRestoredOwnership(),
    });
  }

  private restoreSessionRecordIfNeeded(options: TInteractiveSessionOptions): void {
    if (!options.resumeSessionId || !this.recordClaim) return;
    const copy =
      this.startedAsFork ||
      ('workspaceMovedFrom' in options && options.workspaceMovedFrom !== undefined);
    // The claim's own read is the one the session restores from — gated there, so nothing can swap
    // the file between a check and the restore. A copy claims its source only for that read. Accepted
    // bytes are raised only after restore, or at the binding move for a revocable owner decision.
    const outcome = this.recordClaim.readForRestore(options.resumeSessionId, this.startedAsFork);
    try {
      if (options.resumeAdmissionSignal !== undefined && outcome.status === 'valid' && outcome.record.sandboxSnapshotId) {
        throw new Error('This session uses a sandbox snapshot that cannot be cancelled safely; review it in a local interactive terminal.');
      }
      if (outcome.status === 'valid') options.checkRestoredRecord?.(outcome.record);
      this.restoreFromOutcome(options.resumeSessionId, outcome, copy);
      options.resumeAdmissionSignal?.throwIfAborted();
      if (options.resumeAdmissionSignal === undefined) this.recordClaim.restored();
    } finally {
      if (this.startedAsFork) this.recordClaim.copied();
    }
  }

  private restoreFromOutcome(
    resumeSessionId: string,
    outcome: TSessionLoadOutcome,
    copy: boolean,
  ): void {
    if (!this.sessionStore) return;
    // A record that is there and unreadable here (locked above all) is refused, never resumed empty
    // under its id: after an unlock the first save would replace the conversation with the empty one.
    const refusal = resumeRefusal(resumeSessionId, outcome, true);
    if (refusal !== undefined) throw refusal;
    if (copy && outcome.status === 'valid' && outcome.record.pendingExecution)
      throw new Error('Resolve the pending execution before copying its conversation');
    const restored = loadSessionRecord(this.sessionStore, resumeSessionId, this.session, outcome);
    this.histTracker.restoreState({
      history: restored.history,
      memoryEvents: restored.memoryEvents,
      usedMemoryReferences: restored.usedMemoryReferences,
      contextReferences: restored.contextReferences,
      skillActivationEvents: restored.skillActivationEvents,
    });
    if (restored.sessionName) this.sessionName = restored.sessionName;
    this.bgTracker.restoreState(
      {
        tasks: restored.backgroundTasks,
        taskEvents: restored.backgroundTaskEvents,
        groups: restored.backgroundJobGroups,
        groupEvents: restored.backgroundJobGroupEvents,
      },
      !copy,
    );
    this.pendingRestoreMessages = restored.pendingRestoreMessages;
    this.pendingRestoreConversation = restored.pendingRestoreConversation;
    if (
      !copy &&
      outcome.status === 'valid' &&
      this.executionJournals !== undefined &&
      this.recordClaim?.holdsWriter(resumeSessionId)
    )
      this.pendingManagedRestoreOwner = { id: outcome.record.id, cwd: outcome.record.cwd };
    // A fork is a copy, prompt included; the deferred path applies it after assembly.
    this.restoredSystemPrompt = restored.restoredSystemPrompt;
    this.restoredSystemPromptManifest = restored.restoredSystemPromptManifest;
    if (this.session && this.startedAsFork && restored.restoredSystemPrompt !== undefined) {
      this.session.updateSystemMessage(
        restored.restoredSystemPrompt,
        restored.restoredSystemPromptManifest,
      );
    }
    this.sandboxSnapshotId = this.startedAsFork ? undefined : restored.sandboxSnapshotId;
    // A fork starts fresh; a true resume restores any in-flight goal so pursuit continues.
    if (!this.startedAsFork && restored.goal) {
      this.goalController.restore(restored.goal);
      if (restored.goal.status !== 'active') this.endedBeforeResume = restored.goal;
    }
    // Likewise restore an in-flight plan artifact on a true resume (not a fork).
    if (!this.startedAsFork && restored.plan) this.planController.restore(restored.plan);
    if (!this.startedAsFork) this.selfPacedLoops.restore(restored.sessionLoops);
    // Restore the active checkpoint branch on a true resume (graceful on manifest drift).
    if (!this.startedAsFork) this.histTracker.restoreActiveBranch(restored.activeBranch);
    if (this.session && restored.pendingRestoreMessages === null) {
      // Injected-session path: messages were injected immediately — sync context estimate.
      this.session.syncContextFromHistory();
      this.emit('context_update', this.getContextState());
    }
  }

  private startAsyncInitializationIfNeeded(
    options: TInteractiveSessionOptions,
    hasInjectedSession: boolean,
  ): void {
    if (hasInjectedSession) return;
    const stdOpts = options as IInteractiveSessionStandardOptions;
    this.initPromise = this.initializeAsync(stdOpts);
    this.initPromise.catch((error: unknown) => {
      this.initFailure = error instanceof Error ? error : new Error(String(error));
      // A session that never came to exist holds nothing: its claim ends with the build.
      if (options.resumeAdmissionSignal === undefined) this.recordClaim?.end();
      else this.recordClaim?.discard();
    });
  }
  private async initializeAsync(options: IInteractiveSessionStandardOptions): Promise<void> {
    const canPersistProjectPermission =
      createProjectPermissionPersistence(
        options.projectAccess,
        options.projectSettingsPaths,
        options.host,
      ) !== undefined;
    // Initialization reads the project from the directory the session is bound to.
    const initOptions =
      (options.cwd ?? '') === this.workspace.cwd
        ? options
        : { ...options, cwd: this.workspace.cwd };
    const result = await initializeInteractiveSessionAsync(initOptions, {
      sandboxSnapshotId: this.sandboxSnapshotId,
      resumeSessionId: this.resumeSessionId,
      pendingRestoreMessages: this.pendingRestoreMessages,
      pendingRestoreConversation: this.pendingRestoreConversation,
      pendingManagedRestoreOwner: this.pendingManagedRestoreOwner,
      ...(this.executionJournals === undefined
        ? {}
        : { assertJournalWriter: this.assertManagedRestartWriter }),
      restoredSystemPrompt: this.restoredSystemPrompt,
      restoredSystemPromptManifest: this.restoredSystemPromptManifest,
      // `context` is optional here so this stays assignable to the narrower
      // `TInteractivePermissionHandler` this deps field is typed as (2 args). The callers that supply
      // one — the session's approval path (the call's `executionId`) and the subagent runners (a
      // `requester`, a `signal`) — hold this same function through the session layer's wider
      // `TPermissionHandler` and call it with three.
      permissionHandler: (toolName: string, toolArgs: TToolArgs, context?: IPermissionAskContext) =>
        this.promptRegistry.requestPermission(
          toolName,
          toolArgs,
          canPersistProjectPermission,
          context,
        ),
      askHandler: this.askHandler,
      onTextDelta: (delta) => this.execCtrl.handleTextDelta(delta),
      onThinkingDelta: (delta) => this.emit('thinking_delta', delta),
      onContextUpdate: (state) => this.emit('context_update', state),
      onCompactEvent: (event) => this.execCtrl.handleCompactEvent(event),
      onToolExecution: (event) => this.execCtrl.handleToolExecution(event),
      onProviderCall: (observation) => this.handleProviderCall(observation),
      checkpointHistory: () => this.persistCurrentSession(true),
      executeModelCommand: (command, args, signal) =>
        this.executeModelCommand(command, args, signal),
      isModelCommandInvocable: (command) =>
        this.skillRouter.commandExecutor.isModelInvocable(command),
      commandDescriptors: this.skillRouter.commandExecutor.listModelInvocableCommands(),
      commandSemanticRoles: this.skillRouter.commandExecutor.getSemanticRoles(),
      pluginSkills: this.pluginSkills,
      setEditCheckpointStore: (store) => this.histTracker.setEditCheckpointStore(store),
      // The reply answers the turn in progress, over whatever carrier the host attached by then.
      peerReply: {
        activeTurn: () => this.execCtrl.activePeerTurn,
        sender: () => {
          const peers = this.getCommandHostAdapters().localPeers;
          const send = peers?.send;
          return send === undefined ? undefined : (...args) => send.apply(peers, args);
        },
      },
      // Every file the model would send is put to the operator, whatever the mode or rules say.
      peerSendFile: {
        activeTurn: () => this.execCtrl.activePeerTurn,
        cwd: () => this.getCwd(),
        prepare: () => {
          const peers = this.getCommandHostAdapters().localPeers;
          const prepare = peers?.prepareFile;
          return prepare === undefined ? undefined : (...args) => prepare.apply(peers, args);
        },
        confirm: async (question) => {
          const response = await this.askHandler({
            id: `peer-send-file-${Date.now()}`,
            // Quoted, so a name holding control characters cannot repaint the question.
            title: `Send ${JSON.stringify(question.path)} to session ${JSON.stringify(question.to)}?`,
            description:
              `${question.size} bytes, sha256 ${question.sha256}. The other session keeps a copy ` +
              'aside; nothing there opens it on its own.',
            options: [
              { value: 'send', label: 'Send this file' },
              { value: 'cancel', label: 'Do not send' },
            ],
          });
          return response.type === 'answer' && response.values[0] === 'send';
        },
      },
    });
    if (options.resumeAdmissionSignal?.aborted === true) {
      void result.session.shutdown({ reason: 'other' }).catch(() => undefined);
      options.resumeAdmissionSignal.throwIfAborted();
    }
    // A new session claims its id before its first save; a resumed one already holds it.
    try {
      this.recordClaim?.claimSession(result.session.getSessionId());
    } catch (error) {
      // allow-fallback: the session is abandoned before it is used; its own shutdown is best-effort.
      void result.session.shutdown({ reason: 'other' }).catch(() => undefined);
      throw error;
    }
    this.session = result.session;
    this.agentsFileEntries = result.agentsFileEntries;
    this.projectNotesFileEntries = result.projectNotesFileEntries;
    this.rebuildSystemMessage = result.rebuildSystemMessage;
    this.autoCompactThresholdSource = result.autoCompactThresholdSource;
    this.histTracker.recordSystemContextFiles([
      ...result.agentsFileEntries,
      ...result.projectNotesFileEntries,
    ]);
    this.pendingRestoreMessages = null;
    this.pendingRestoreConversation = null;
    this.pendingManagedRestoreOwner = undefined;
    if (options.workspaceMovedFrom !== undefined && this.resumeSessionId !== undefined) {
      this.announceWorkspaceMove(options.workspaceMovedFrom, result.agentsFileEntries);
    }
    this.initialized = true;
    if (options.resumeAdmissionSignal === undefined) {
      try {
        this.subscribeBackgroundTasks(this.session);
      } catch (error) {
        this.initialized = false;
        this.session = null;
        this.bgTracker.releaseTaskIdReservation();
        this.clearAutonomousTimers();
        await result.session.shutdown({ reason: 'other' }).catch(() => undefined);
        throw error;
      }
      this.resumeSelfPacedLoops();
      this.persistCurrentSession();
      this.emit('context_update', this.getContextState());
    }
  }

  /** Activate a privately initialized owner acceptance only as its binding moves onto it. */
  commitAcceptedAdmission(): boolean {
    const admission = this.pendingAcceptedAdmission;
    if (admission === undefined) return !this.discardedAcceptedAdmission;
    admission.signal.throwIfAborted();
    const session = this.getSessionOrThrow();
    this.recordClaim?.assertAcceptedStillCurrent();
    try {
      this.recordClaim?.restored();
    } catch (error) {
      if (isSessionAuthorshipRefusedError(error)) throw error;
      // An I/O error can follow the on-disk replacement. Keep the binding where it is, but do not
      // run or save this session when the adoption result cannot be confirmed.
      this.discardAcceptedAdmission();
      try {
        this.reportBackgroundError(new Error(
          'The session may have been marked as yours, but the result could not be confirmed. ' +
          'No turns will start here; reopen it in a local interactive terminal to check it.',
        ), 'session-admission');
      } catch {
        // allow-fallback: an observer cannot turn an uncertain write into a false rollback.
      }
      return false;
    }
    admission.signal.removeEventListener('abort', admission.onAbort);
    this.pendingAcceptedAdmission = undefined;
    // Adoption has committed: an observer or subsequent activation step cannot undo the binding.
    const steps = [
      () => this.subscribeBackgroundTasks(session),
      () => this.resumeSelfPacedLoops(),
      () => this.persistCurrentSession(),
      () => this.emit('context_update', this.getContextState()),
      () => this.resumeGoalIfActive(),
    ];
    for (const step of steps) {
      try {
        step();
      } catch (error) {
        try {
          this.reportBackgroundError(error instanceof Error ? error : new Error(String(error)), 'session-admission');
        } catch {
          // allow-fallback: reporting cannot undo a record already adopted at this binding.
        }
      }
    }
    return true;
  }

  /** Drop a private accepted session without starting work or creating a sandbox snapshot. */
  discardAcceptedAdmission(): void {
    const admission = this.pendingAcceptedAdmission;
    if (admission === undefined) return;
    admission.signal.removeEventListener('abort', admission.onAbort);
    this.pendingAcceptedAdmission = undefined;
    admission.onAbort();
  }

  /** Tell the model (once) that it now works in this directory, with what it loaded. */
  private announceWorkspaceMove(
    fromCwd: string,
    instructions: readonly IWorkspaceMoveInstructions[],
  ): void {
    const notice = buildWorkspaceMoveNotice({
      fromCwd,
      toCwd: this.workspace.cwd,
      restricted: this.workspace.projectAccess.status === 'restricted',
      instructions,
    });
    this.getSessionOrThrow().injectMessage('user', notice);
    this.histTracker.append(
      messageToHistoryEntry(createSystemMessage(`Moved from ${fromCwd} to ${this.workspace.cwd}.`)),
    );
  }

  protected async ensureInitialized(): Promise<void> {
    if (!this.initialized && this.initPromise) await this.initPromise;
    // Only a session with a journal waits here; any other session's admission takes no extra tick.
    const held = this.refreshUnresolvedExecutions();
    if (held !== undefined) await held;
  }

  /** Read once per session; a failed read is kept, so input stays refused rather than guessed at. */
  private unresolvedHold: Promise<void> | undefined;
  private refreshUnresolvedExecutions(): Promise<void> | undefined {
    const session = this.session;
    if (session === null || this.executionJournals === undefined) return undefined;
    this.unresolvedHold ??= session.refreshUnresolvedExecutions().then(() => undefined);
    return this.unresolvedHold;
  }

  /**
   * A provider call of the session settled. A side call is never a turn: it is recorded as its own
   * usage observation, with the turn it ran inside when it did. Any other call belongs to the
   * turn that made it. A host that meters is told of every call.
   */
  private handleProviderCall(observation: TProviderCallObservation): void {
    this.recordProviderCall(observation);
    try {
      this.hostProviderCall?.(observation);
    } catch {
      // A host's metering callback never affects the session.
    }
  }

  private recordProviderCall(observation: TProviderCallObservation): void {
    const turnId = this.execCtrl.currentTurnId;
    const records = sideCallUsageEntries(observation, turnId);
    if (records === undefined) {
      this.execCtrl.handleProviderCall(observation);
      return;
    }
    if (this.execCtrl.shuttingDown || records.length === 0) return;
    if (turnId !== undefined) {
      this.execCtrl.deferToRunningTurn(records);
      return;
    }
    for (const entry of records) this.histTracker.append(entry);
    if (!this.execCtrl.executing) this.persistCurrentSession();
  }

  protected getSessionOrThrow(): Session {
    if (!this.session) {
      if (this.initFailure) throw this.initFailure;
      throw new Error('InteractiveSession not initialized. Call submit() or await initialization.');
    }
    return this.session;
  }

  getCwd(): string {
    if (!this.workspace.cwd) throw new Error('cwd is not set — provide cwd in session options');
    return this.workspace.cwd;
  }

  /**
   * The durable-memory port the `/memory` command host context reads/writes through.
   * Returns the surface-injected store (ONE shared instance, so command operations are the SSOT with
   * startup + capture — no split-brain), and throws `WorkspaceAuthorityRequiredError` when the
   * surface supplied none.
   */
  getMemoryStore(): IMemoryStore {
    if (this.injectedMemoryStore) return this.injectedMemoryStore;
    throw new WorkspaceAuthorityRequiredError("Project memory isn't available for this folder.");
  }

  /**
   * The Project panel's "Changes" section. The SAME reader `/git status` runs
   * (`readProjectGitStatus`, `agent-framework/src/git`), over this session's own `cwd` — a
   * `not-a-repository` result is the panel's one plain sentence, never a thrown error.
   */
  async readProjectStatus(): Promise<TProjectStatusRead> {
    const runner = this.frameworkHost.git;
    if (runner === undefined) {
      return {
        kind: 'failed',
        message: 'This host cannot run git, so project changes are not available.',
      };
    }
    const result = await readProjectGitStatus(runner, this.getCwd());
    if (!result.ok) return { kind: 'failed', message: result.message };
    if (!result.repository) return { kind: 'not-a-repository' };
    return {
      kind: 'status',
      ...(result.branch !== undefined ? { branch: result.branch } : {}),
      unborn: result.unborn,
      files: result.files,
      truncated: result.truncated,
    };
  }

  /**
   * The Project panel's "File diff" section, for one file `readProjectStatus` reported.
   * `readProjectGitDiff` checks workspace containment itself (`isPathInside`) before any git
   * or filesystem call.
   */
  async readProjectDiff(path: string): Promise<TProjectDiffRead> {
    const { git: runner, files } = this.frameworkHost;
    if (runner === undefined) {
      return {
        kind: 'failed',
        message: 'This host cannot run git, so file diffs are not available.',
      };
    }
    // The containment decision needs the host's symlink-aware check; without one the path cannot be
    // proven inside the workspace, so no external call is made for it.
    if (files === undefined) {
      return {
        kind: 'failed',
        message: 'This host cannot read files, so file diffs are not available.',
      };
    }
    const result = await readProjectGitDiff(runner, this.getCwd(), path, files);
    if (result.ok)
      return { kind: 'diff', diffLines: result.diffLines, truncated: result.truncated };
    if (result.code === 'not_a_repository') return { kind: 'not-a-repository' };
    if (result.code === 'outside_workspace') return { kind: 'outside-workspace' };
    return { kind: 'failed', message: result.message };
  }

  /**
   * The Project panel's "Memory" section: the SAME store `/memory show` reads
   * (`getMemoryStore()`), read-only. `getMemoryStore()` throwing (memory off by default, or
   * unavailable on this host — `WorkspaceAuthorityRequiredError`) becomes the panel's plain message,
   * never a thrown error — the same fix `executeMemoryCommand` needed for the red toast.
   */
  async readProjectMemory(): Promise<TProjectMemoryRead> {
    let store: IMemoryStore;
    try {
      store = this.getMemoryStore();
    } catch (error) {
      return {
        kind: 'unavailable',
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const memory = await store.loadStartupMemory();
    return {
      kind: 'memory',
      content: memory.content,
      path: memory.path,
      truncated: memory.truncated,
    };
  }

  get sessionId(): string {
    return this.session?.getSessionId() ?? '';
  }

  on<E extends TInteractiveEventName>(event: E, handler: IInteractiveSessionEvents[E]): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(handler as (...args: unknown[]) => void);
  }

  off<E extends TInteractiveEventName>(event: E, handler: IInteractiveSessionEvents[E]): void {
    this.listeners.get(event)?.delete(handler as (...args: unknown[]) => void);
    // If a surface just detached and the gating event dropped to zero listeners,
    // reconcile any still-parked prompt of that kind fail-closed (a disconnect mid-prompt cannot hang).
    if (event === 'permission_request' || event === 'ask_request') {
      this.promptRegistry.reconcileOnDetach(event);
    }
  }

  private emit<E extends TInteractiveEventName>(
    event: E,
    ...args: Parameters<IInteractiveSessionEvents[E]>
  ): void {
    const handlers = this.listeners.get(event);
    if (handlers) for (const handler of handlers) handler(...args);
  }

  listRuntimeTools(): Promise<IToolSchema[]> {
    return this.runtimeTools.listRuntimeTools();
  }

  readToolAppView(viewId: string): IToolAppView | undefined {
    return this.execCtrl.appViews.get(viewId);
  }

  async invokeRuntimeTool(
    name: string,
    parameters: TToolParameters,
    options?: IRuntimeToolInvokeOptions,
  ): Promise<IToolExecutionResult> {
    const leave = this.enterActivity();
    try {
      return await this.runtimeTools.invokeRuntimeTool(name, parameters, options);
    } finally {
      leave?.();
    }
  }

  /**
   * The permit for work a person or a client asks this session to start, or a refusal that says why
   * it cannot start now. Without a host admission there is nothing to hold.
   */
  private enterActivity(): (() => void) | undefined {
    const permit = this.admitAutonomous();
    if (permit === 'refused') throw new Error(SESSION_PAUSED_MESSAGE);
    return permit;
  }

  /**
   * The permit for work this session starts on its own, or `'refused'` when the host is closed to
   * it: the caller then leaves what the work stands for exactly as it was and asks again later.
   */
  private admitAutonomous(): (() => void) | 'refused' | undefined {
    if (this.sessionActivity === undefined) return undefined;
    const leave = this.sessionActivity.enter();
    return leave === undefined ? 'refused' : onceReleased(leave);
  }

  /**
   * Asks `retry` again once the host admission may have reopened. A failure is reported, never
   * thrown from a timer.
   */
  private holdStart(key: string, retry: () => void): void {
    this.heldStarts.hold(key, () => {
      try {
        retry();
      } catch (error) {
        this.reportBackgroundError(
          error instanceof Error ? error : new Error(String(error)),
          'session-admission',
        );
      }
    });
  }

  async submit(
    input: string,
    displayInput?: string,
    rawInput?: string,
    options: ISubmitOptions = {},
  ): Promise<ITurnHandle> {
    // No provider is configured yet — refuse the turn outright rather than reaching the
    // placeholder provider. A client shows a setup screen instead of a composer while this holds
    // (see `getStatusSnapshot().setupRequired`); this is the backstop for one that submits anyway.
    if (this.setupRequired) {
      throw new ProviderConfigError('Connect a model provider to start.');
    }
    // This public attribution surface is not source admission. Reserve the namespace so an SDK
    // caller cannot replace an authenticated external sender's pending queue entry by id collision.
    if (options.turnSource === 'external' || options.driverId?.startsWith('external:')) {
      throw new Error('external event turns must use an explicitly opened external source');
    }
    // A peer's message carries no authority, yet it runs this session's model: bounded per sender.
    if (options.turnSource === 'peer' && options.driverId?.startsWith('peer:') === true) {
      const refusal = this.peerTurnRate.admit(options.driverId);
      if (refusal !== undefined) throw new Error(refusal);
    }
    return this.submitNewTurn(
      input,
      displayInput,
      rawInput,
      publicTurnOptions(options),
      options.onAccepted,
    );
  }

  /** Explicit host opt-in for one external-event grant; its verifier alone decides who is admitted. */
  async openExternalEventSource(
    options: IExternalEventSourceOptions,
  ): Promise<IExternalEventSource> {
    await this.ensureInitialized();
    if (this.execCtrl.shuttingDown) throw new Error('Interactive session is shutting down.');
    const createVerifier = this.externalEventVerifierFactory;
    if (createVerifier === undefined) {
      throw new Error('external event grants need a verifier factory from the session host');
    }
    this.externalEventIngress ??= new ExternalEventIngress({
      createVerifier,
      ...(this.externalEventGrantHistory !== undefined
        ? { history: this.externalEventGrantHistory }
        : {}),
      getPermissionMode: () => this.getSessionOrThrow().getPermissionMode(),
      isShuttingDown: () => this.execCtrl.shuttingDown,
      addPermissionModeGuard: (guard) => this.getSessionOrThrow().addPermissionModeGuard(guard),
      submit: (input, turnOptions) =>
        this.submitNewTurn(
          input,
          undefined,
          undefined,
          publicTurnOptions(turnOptions),
          turnOptions.onAccepted,
        ),
    });
    return this.externalEventIngress.open(options);
  }
  private async submitNewTurn(
    input: string,
    displayInput?: string,
    rawInput?: string,
    options: ITurnOptions = {},
    onAccepted?: (handle: ITurnHandle) => void,
    admittedActivity?: () => void,
  ): Promise<ITurnHandle> {
    return submitNewTurn(input, displayInput, rawInput, options, {
      onAccepted,
      sessionActivity:
        admittedActivity === undefined ? this.sessionActivity : { enter: () => admittedActivity },
      execCtrl: this.execCtrl,
      ensureInitialized: () => this.ensureInitialized(),
      assertInputAllowed: () => this.admitInput(),
      executeAcceptedTurn: (entry) => this.executeAcceptedTurn(entry),
      emitDropped: (driverId, maxDepth) =>
        this.emit(
          'user_message',
          `[remote-control] input from ${driverId} was dropped — the co-drive queue is full ` +
            `(max ${maxDepth}). Try again after the current work settles.`,
        ),
      isWakeStopped: (wakeTaskId) => this.stoppedWakeTaskIds.has(wakeTaskId),
    });
  }
  private async resumeQueuedTurn(entry: IQueuedInput): Promise<void> {
    if (this.execCtrl.shuttingDown) throw new Error('Interactive session is shutting down.');
    await this.executeAcceptedTurn(entry);
  }

  private async executeAcceptedTurn(entry: IQueuedInput): Promise<void> {
    const permit = entry.options.activityPermit;
    permit?.begin();
    try {
      await this.runAcceptedTurn(entry);
    } finally {
      permit?.release();
    }
  }

  private async runAcceptedTurn(entry: IQueuedInput): Promise<void> {
    if (!this.admitRestoredWake(entry)) return;
    try {
      this.getSessionOrThrow().assertInputAllowed();
    } catch (error) {
      this.execCtrl.turns.fail(
        entry.turnId,
        error instanceof Error ? error : new Error(String(error)),
      );
      if (entry.options.wakeTaskId) this.execCtrl.wakeTaskIds.delete(entry.options.wakeTaskId);
      throw error;
    }
    const identity = this.parseSelfPacedWakeId(entry.options.wakeTaskId);
    const selfPaced = identity ? this.selfPacedLoops.get(identity.loopId) : undefined;
    const scheduled = entry.options.wakeTaskId
      ? this.getBackgroundTaskManager()?.get(entry.options.wakeTaskId)
      : undefined;
    // A stale queued wake must not read a default file or stop a newer generation on load failure.
    if (
      identity &&
      (!selfPaced ||
        !markSelfPacedLoopRunning(selfPaced, identity.generation, Date.now()) ||
        this.sessionLoopsDisabled ||
        this.selfPacedLoops.isSuspended())
    ) {
      this.execCtrl.turns.refuse(entry.turnId, 'cancelled');
      this.execCtrl.wakeTaskIds.delete(entry.options.wakeTaskId!);
      return;
    }
    let input = entry.input;
    const liveFixedDefault =
      scheduled?.metadata?.['sessionLoopDefaultPrompt'] === true &&
      scheduled.kind === 'scheduled' &&
      scheduled.schedule?.agentInstruction === scheduled.metadata['sessionLoopDefaultPromptSeed'];
    if (selfPaced?.useDefaultPrompt || liveFixedDefault) {
      try {
        if (!this.resolveDefaultLoopPrompt)
          throw new Error('Default loop prompt resolver is unavailable.');
        const resolved = this.resolveDefaultLoopPrompt().trim();
        if (!resolved || utf8ByteLength(resolved) > 4_096) {
          throw new Error('Default loop prompt must contain 1–4096 UTF-8 bytes.');
        }
        input = resolved;
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (identity) {
          try {
            await this.stopSelfPacedLoop(
              identity.loopId,
              'Default loop prompt could not be loaded',
            );
          } catch (stopError) {
            this.reportBackgroundError(
              stopError instanceof Error ? stopError : new Error(String(stopError)),
              'session-loop',
            );
          }
        }
        this.execCtrl.turns.fail(entry.turnId, failure);
        if (entry.options.wakeTaskId) this.execCtrl.wakeTaskIds.delete(entry.options.wakeTaskId);
        this.reportBackgroundError(failure, 'session-loop');
        return;
      }
    }
    const displayInput =
      selfPaced?.useDefaultPrompt || liveFixedDefault ? input : entry.displayInput;
    if (identity) {
      const current = selfPaced;
      const running = current && markSelfPacedLoopRunning(current, identity.generation, Date.now());
      if (!running || this.sessionLoopsDisabled || this.selfPacedLoops.isSuspended()) {
        this.execCtrl.turns.refuse(entry.turnId, 'cancelled');
        this.execCtrl.wakeTaskIds.delete(entry.options.wakeTaskId!);
        return;
      }
      try {
        this.selfPacedLoops.commit(running);
      } catch (error) {
        this.execCtrl.turns.fail(
          entry.turnId,
          error instanceof Error ? error : new Error(String(error)),
        );
        this.execCtrl.wakeTaskIds.delete(entry.options.wakeTaskId!);
        throw error;
      }
    }
    // Startup memory is retained in the system prompt. Read the authoritative store again before
    // each turn so a user correction, forgetting, or another session's curation replaces that cache.
    if (this.startupMemoryEnabled && this.injectedMemoryStore && this.rebuildSystemMessage) {
      const memory = await this.injectedMemoryStore.loadStartupMemory();
      this.rebuildLivePrompt({ memoryMd: memory.content });
    }
    // The shutdown that began meanwhile found no turn to stop, and none starts after it.
    if (this.execCtrl.shuttingDown) {
      const error = new Error('Interactive session is shutting down.');
      this.execCtrl.turns.fail(entry.turnId, error);
      if (entry.options.wakeTaskId) this.execCtrl.wakeTaskIds.delete(entry.options.wakeTaskId);
      throw error;
    }
    if (!this.admitRestoredWake(entry)) return;
    await this.execCtrl.executePrompt(
      input,
      displayInput,
      entry.rawInput,
      this.agentsFileEntries,
      this.projectNotesFileEntries,
      this.rebuildSystemMessage,
      (agents, claude) => {
        this.agentsFileEntries = agents;
        this.projectNotesFileEntries = claude;
        this.histTracker.recordSystemContextFiles([...agents, ...claude]);
      },
      (queuedEntry) => this.resumeQueuedTurn(queuedEntry),
      entry.turnId,
      entry.options,
    );
  }

  // Active-turn attribution; null when idle.
  getActiveDriverId(): TDriverId | null {
    return this.execCtrl.activeDriverId;
  }

  // Queued co-drive input count.
  getPendingCount(): number {
    return this.execCtrl.pendingCount();
  }

  /**
   * Inject a background wake; coalesce repeated in-flight wakes by source task id.
   *
   * The woken turn is an ordinary `submitNewTurn` and runs under THIS session's
   * permission configuration (mode, rules, hooks, consent) — a schedule carries no policy of its own,
   * by the decision recorded on `IScheduledBackgroundTaskRequest`. `turnSource: 'agent-wakeup'` is
   * how a consumer tells it apart from a typed prompt; it does not change what the turn may do.
   *
   * A host admission that refuses the wake does not consume it: it is held and asked again until
   * the host reopens, and `true` still means accepted.
   */
  requestWakeup(instruction: string, sourceTaskId: string, displayInput?: string): boolean {
    return this.admitWakeup(instruction, sourceTaskId, displayInput);
  }

  /** `wanted` is asked again before a held wake runs, so intent withdrawn meanwhile is not started. */
  private admitWakeup(
    instruction: string,
    sourceTaskId: string,
    displayInput?: string,
    wanted: () => boolean = () => true,
  ): boolean {
    // Every turn a goal, a loop or a schedule starts on its own comes through here.
    if (this.execCtrl.shuttingDown || this.recordClaim?.canStartAutonomousWork() === false) {
      return false;
    }
    try {
      this.getSessionOrThrow().assertInputAllowed();
    } catch (error) {
      this.reportBackgroundError(
        error instanceof Error ? error : new Error(String(error)),
        'session-loop',
      );
      return false;
    }
    const task = this.getBackgroundTaskManager()?.get(sourceTaskId);
    if (task?.metadata?.['sessionLoopSelfPaced'] === true) {
      const loopId = task.metadata['sessionLoopId'];
      const generation = task.metadata['sessionLoopGeneration'];
      return (
        typeof loopId === 'string' &&
        typeof generation === 'number' &&
        Number.isSafeInteger(generation) &&
        this.admitSelfPacedWake(loopId, generation)
      );
    }
    const blocked = sessionLoopBlockReason(task, Date.now(), this.sessionLoopsDisabled);
    if (blocked) {
      this.stoppedWakeTaskIds.add(sourceTaskId);
      void this.cancelBackgroundTask(sourceTaskId, `Session loop ${blocked}`).catch((error) =>
        this.reportBackgroundError(
          error instanceof Error ? error : new Error(String(error)),
          'session-loop',
        ),
      );
      return false;
    }
    const firstWakeEligibility = sessionLoopFirstWakeEligibility(task, Date.now());
    if (firstWakeEligibility === 'invalid') {
      this.stoppedWakeTaskIds.add(sourceTaskId);
      void this.cancelBackgroundTask(
        sourceTaskId,
        'Invalid session loop first-fire boundary',
      ).catch((error) =>
        this.reportBackgroundError(
          error instanceof Error ? error : new Error(String(error)),
          'session-loop',
        ),
      );
      return false;
    }
    if (firstWakeEligibility === 'early') return false;
    if (this.stoppedWakeTaskIds.has(sourceTaskId)) return false;
    if (this.execCtrl.wakeTaskIds.has(sourceTaskId) || this.heldStarts.has(sourceTaskId)) {
      return false;
    }
    const leave = this.admitAutonomous();
    if (leave === 'refused') {
      this.holdStart(sourceTaskId, () => {
        if (wanted()) this.admitWakeup(instruction, sourceTaskId, displayInput, wanted);
      });
      return true;
    }
    this.execCtrl.wakeTaskIds.add(sourceTaskId);
    // The wake turn runs detached — route its rejection to reportBackgroundError instead of
    // letting it vanish (e.g. a turn error, or the "shutting down" throw when a wake races teardown).
    void this.submitNewTurn(
      instruction,
      displayInput,
      undefined,
      { turnSource: 'agent-wakeup', wakeTaskId: sourceTaskId },
      undefined,
      leave,
    ).catch((error) => {
      this.execCtrl.wakeTaskIds.delete(sourceTaskId);
      if (error instanceof StoppedWakeSubmissionError) return;
      this.reportBackgroundError(
        error instanceof Error ? error : new Error(String(error)),
        'agent-wakeup',
      );
    });
    return true;
  }

  private clearAutonomousTimers(): void {
    for (const timer of this.sessionLoopExpiryTimers.values()) clearTimeout(timer);
    this.sessionLoopExpiryTimers.clear();
    this.heldStarts.clear();
  }

  private armSessionLoopExpiry(task: IBackgroundTaskState, retryDelayMs?: number): void {
    const expiry = sessionLoopExpiry(task);
    if (expiry === undefined) return;
    const previous = this.sessionLoopExpiryTimers.get(task.id);
    if (previous) clearTimeout(previous);
    const delay = retryDelayMs ?? Math.max(0, Number.isFinite(expiry) ? expiry - Date.now() : 0);
    const timer = setTimeout(() => {
      this.sessionLoopExpiryTimers.delete(task.id);
      const live = this.getBackgroundTaskManager()?.get(task.id);
      if (
        !live ||
        live.status === 'cancelled' ||
        live.status === 'completed' ||
        live.status === 'failed'
      ) {
        return;
      }
      void this.cancelBackgroundTask(task.id, 'Session loop expired').catch((error) => {
        this.reportBackgroundError(
          error instanceof Error ? error : new Error(String(error)),
          'session-loop',
        );
        if (!this.execCtrl.shuttingDown) this.armSessionLoopExpiry(live, 60_000);
      });
    }, delay);
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
    this.sessionLoopExpiryTimers.set(task.id, timer);
  }

  override listSchedules(): IBackgroundTaskState[] {
    return [
      ...super.listSchedules(),
      ...this.bgTracker.listHeldSessionLoops().filter((task) => task.kind === 'scheduled'),
    ];
  }

  private assertNotSelfPacedTimer(taskId: string): void {
    if (this.getBackgroundTaskManager()?.get(taskId)?.metadata?.['sessionLoopSelfPaced'] === true) {
      throw new Error('This timer belongs to a self-paced loop; manage it with /loop instead.');
    }
  }

  override async pauseSchedule(taskId: string): Promise<void> {
    this.assertNotSelfPacedTimer(taskId);
    await super.pauseSchedule(taskId);
  }

  override async resumeSchedule(taskId: string): Promise<void> {
    this.assertNotSelfPacedTimer(taskId);
    await super.resumeSchedule(taskId);
  }

  override async editSchedule(
    taskId: string,
    patch: Parameters<InteractiveSessionBase['editSchedule']>[1],
  ): Promise<void> {
    this.assertNotSelfPacedTimer(taskId);
    await super.editSchedule(taskId, patch);
  }

  /** Session-owned self-paced loops remain addressable after a one-shot timer has completed. */
  listSelfPacedLoops(): readonly ISessionLoopState[] {
    return this.selfPacedLoops.list();
  }

  protected override getSelfPacedLoopWorkspaceSummaries(): readonly IExecutionSelfPacedLoopSummary[] {
    return this.selfPacedLoops.list().map((loop) => ({
      loopId: loop.loopId,
      instruction: loop.instruction,
      phase: loop.phase,
      createdAt: loop.createdAt,
      ...(loop.delaySeconds === undefined ? {} : { delaySeconds: loop.delaySeconds }),
      ...(loop.reason === undefined ? {} : { reason: loop.reason }),
    }));
  }

  protected override getSelfPacedLoopDetail(loopId: string): ISessionLoopState | undefined {
    return this.selfPacedLoops.get(loopId);
  }

  async createSelfPacedLoop(
    instruction: string,
    options: { useDefaultPrompt?: boolean } = {},
  ): Promise<ISessionLoopState> {
    await this.ensureInitialized();
    this.assertAutonomyAllowed();
    this.getSessionOrThrow().assertInputAllowed();
    if (this.sessionLoopsDisabled) throw new Error('Session loops are disabled by the host.');
    if (!this.sessionStore) throw new Error('A session store is required for a resumable loop.');
    const fixedCount = this.listSchedules().filter(
      (task) =>
        task.metadata?.['sessionLoop'] === true &&
        task.metadata?.['sessionLoopSelfPaced'] !== true &&
        task.status !== 'cancelled' &&
        task.status !== 'completed' &&
        task.status !== 'failed',
    ).length;
    const dynamicCount = this.selfPacedLoops
      .list()
      .filter((state) => state.phase !== 'stopped' && state.phase !== 'expired').length;
    if (fixedCount + dynamicCount >= 3) {
      throw new Error('At most 3 active loops are allowed. Stop one before creating another.');
    }
    const state = createSelfPacedLoopState(`loop_${randomId()}`, instruction, Date.now(), options);
    const leave = this.enterActivity();
    try {
      this.selfPacedLoops.commit(state);
    } catch (error) {
      leave?.();
      throw error;
    }
    this.submitSelfPacedIteration(state, leave);
    return state;
  }

  /** Stop the one loop waiting for its wake; with several waiting, say how to choose. */
  stopWaitingSelfPacedLoop(reason?: string): Promise<TWaitingLoopStopOutcome> {
    return stopWaitingSelfPacedLoop(
      {
        listSelfPacedLoops: () => this.listSelfPacedLoops(),
        stopSelfPacedLoop: (loopId, why) => this.stopSelfPacedLoop(loopId, why),
      },
      reason,
    );
  }

  async stopSelfPacedLoop(loopId: string, reason = 'Loop stopped by user'): Promise<void> {
    if (!this.initialized) await this.ensureInitialized();
    const live = this.selfPacedLoops.get(loopId);
    if (!live) throw new Error(`Self-paced loop not found: ${loopId}`);
    const stopped = stopSelfPacedLoopState(live, reason);
    if (!stopped) return;
    this.selfPacedLoops.commit(stopped);
    const wakeId = this.selfPacedWakeId(live);
    this.heldStarts.drop(wakeId);
    this.stoppedWakeTaskIds.add(wakeId);
    this.execCtrl.removePendingWake(wakeId);
    this.execCtrl.wakeTaskIds.delete(wakeId);
    const timerId = this.selfPacedTimerIds.get(loopId);
    this.selfPacedTimerIds.delete(loopId);
    if (timerId) await this.bgTracker.cancelTask(timerId, reason);
  }

  private selfPacedWakeId(state: ISessionLoopState): string {
    return `self-paced:${state.loopId}:${state.generation}`;
  }

  private parseSelfPacedWakeId(
    wakeId: string | undefined,
  ): { loopId: string; generation: number } | null {
    const match = /^self-paced:(loop_[^:]+):(\d+)$/.exec(wakeId ?? '');
    return match ? { loopId: match[1]!, generation: Number(match[2]) } : null;
  }

  private async finalizeSelfPacedIteration(
    wakeId: string,
    result: IExecutionResult | undefined,
    outcome: 'success' | 'failure' | 'interrupted',
    toolExecutions: readonly { name: string; args: unknown; success: boolean }[],
  ): Promise<void> {
    const identity = this.parseSelfPacedWakeId(wakeId);
    if (!identity) return;
    const current = this.selfPacedLoops.get(identity.loopId);
    if (!current) return;
    const decision =
      outcome === 'success' && result
        ? extractSelfPacedLoopDecision(result.toolSummaries, toolExecutions)
        : { action: 'stop' as const };
    const next = finishSelfPacedLoopTurn(current, identity.generation, decision, Date.now());
    if (!next) return; // A user stop won while the model was running.
    this.selfPacedLoops.commit(next);
    if (next.phase === 'waiting') {
      try {
        await this.armSelfPacedTimer(next);
      } catch (error) {
        await this.stopSelfPacedLoop(next.loopId, 'Could not arm the next timer');
        throw error;
      }
    }
    // Timer creation can yield to a user stop; describe the committed state, not a stale successor.
    const settled = this.selfPacedLoops.get(next.loopId) ?? next;
    const receipt =
      settled.phase === 'waiting'
        ? `Loop ${settled.loopId}: next check in ${settled.delaySeconds}s (${settled.reason}); eligible at ${settled.nextAllowedAt}.`
        : `Loop ${settled.loopId} ${settled.phase}: ${settled.terminalReason}.`;
    this.histTracker.append(messageToHistoryEntry(createSystemMessage(receipt)));
    this.persistCurrentSession();
  }

  private async armSelfPacedTimer(state: ISessionLoopState): Promise<void> {
    if (state.phase !== 'waiting' || !state.nextAllowedAt) return;
    const manager = this.bgTracker.getManagerOrThrow();
    const task = await manager.spawn({
      kind: 'scheduled',
      label: `Loop: ${state.instruction.slice(0, 48)}`,
      mode: 'background',
      parentSessionId: this.getSessionOrThrow().getSessionId(),
      depth: 0,
      cwd: this.getCwd(),
      cronExpression: state.nextAllowedAt,
      agentInstruction: state.instruction,
      metadata: {
        sessionLoop: true,
        sessionLoopSelfPaced: true,
        sessionLoopId: state.loopId,
        sessionLoopGeneration: state.generation,
        sessionLoopExpiresAt: state.expiresAt,
      },
    });
    const current = this.selfPacedLoops.get(state.loopId);
    if (
      !current ||
      current.phase !== 'waiting' ||
      current.generation !== state.generation ||
      task.status !== 'sleeping'
    ) {
      await manager.cancel(task.id, 'Stale self-paced loop timer');
      if (current?.phase === 'waiting' && current.generation === state.generation) {
        throw new Error('Self-paced loop could not arm a resumable timer.');
      }
      return;
    }
    this.selfPacedTimerIds.set(state.loopId, task.id);
  }

  private admitSelfPacedWake(loopId: string, generation: number): boolean {
    const wakeId = `self-paced:${loopId}:${generation}`;
    if (this.selfPacedWakeClaims.has(wakeId) || this.heldStarts.has(wakeId)) return false;
    this.selfPacedWakeClaims.add(wakeId);
    try {
      const current = this.selfPacedLoops.get(loopId);
      if (!current || this.sessionLoopsDisabled || this.selfPacedLoops.isSuspended()) return false;
      const claimed = claimSelfPacedLoopWake(current, generation, Date.now());
      if (!claimed) return false;
      // Admitted before the claim is saved: a refused wake leaves the loop waiting exactly as it was.
      const leave = this.admitAutonomous();
      if (leave === 'refused') {
        this.holdStart(wakeId, () => {
          if (this.canStartAutonomousWake()) this.admitSelfPacedWake(loopId, generation);
        });
        return true;
      }
      try {
        this.selfPacedLoops.commit(claimed);
      } catch (error) {
        leave?.();
        throw error;
      }
      this.selfPacedTimerIds.delete(loopId);
      this.submitSelfPacedIteration(claimed, leave);
      return true;
    } catch (error) {
      this.reportBackgroundError(
        error instanceof Error ? error : new Error(String(error)),
        'session-loop',
      );
      return false;
    } finally {
      this.selfPacedWakeClaims.delete(wakeId);
    }
  }

  /** What a wake's entry point checks before it starts anything, asked again by a held start. */
  private canStartAutonomousWake(): boolean {
    return !this.execCtrl.shuttingDown && this.recordClaim?.canStartAutonomousWork() !== false;
  }

  private resumeSelfPacedLoops(): void {
    try {
      this.getSessionOrThrow().assertInputAllowed();
    } catch (error) {
      this.reportBackgroundError(
        error instanceof Error ? error : new Error(String(error)),
        'session-loop',
      );
      return;
    }
    for (const state of this.selfPacedLoops.list()) {
      // A host kill switch pauses restoration; it must not erase an unexpired persisted loop.
      if (this.sessionLoopsDisabled && Date.now() < Date.parse(state.expiresAt)) continue;
      const next = recoverSelfPacedLoopState(state, Date.now());
      try {
        if (next && next.revision !== state.revision) this.selfPacedLoops.commit(next);
        const current = next ?? state;
        if (current.phase === 'waiting' && !this.sessionLoopsDisabled) {
          void this.armSelfPacedTimer(current).catch(async (error: unknown) => {
            try {
              await this.stopSelfPacedLoop(current.loopId, 'Could not restore timer');
            } catch (stopError) {
              this.reportBackgroundError(
                stopError instanceof Error ? stopError : new Error(String(stopError)),
                'session-loop',
              );
            }
            this.reportBackgroundError(
              error instanceof Error ? error : new Error(String(error)),
              'session-loop',
            );
          });
        }
      } catch (error) {
        this.reportBackgroundError(
          error instanceof Error ? error : new Error(String(error)),
          'session-loop',
        );
      }
    }
  }

  /** Takes over `leave`, the permit the iteration holds until its turn has settled. */
  private submitSelfPacedIteration(state: ISessionLoopState, leave?: () => void): void {
    const wakeId = this.selfPacedWakeId(state);
    if (
      this.recordClaim?.canStartAutonomousWork() === false ||
      this.execCtrl.wakeTaskIds.has(wakeId)
    ) {
      leave?.();
      return;
    }
    this.execCtrl.wakeTaskIds.add(wakeId);
    const input =
      `${state.instruction}\n\nAt the end of this self-paced loop iteration, call ` +
      '`report_loop_decision` exactly once: choose stop, or continue with a 60–3600 second delay and reason.';
    void this.submitNewTurn(
      input,
      state.instruction,
      undefined,
      { turnSource: 'agent-wakeup', wakeTaskId: wakeId },
      undefined,
      leave,
    )
      .then((handle) => {
        void handle.completed.catch((error: unknown) =>
          this.handleSelfPacedSubmissionFailure(state, error),
        );
      })
      .catch((error: unknown) => this.handleSelfPacedSubmissionFailure(state, error));
  }

  private handleSelfPacedSubmissionFailure(state: ISessionLoopState, error: unknown): void {
    const wakeId = this.selfPacedWakeId(state);
    this.execCtrl.wakeTaskIds.delete(wakeId);
    const current = this.selfPacedLoops.get(state.loopId);
    if (current?.generation !== state.generation || current.phase !== 'pending') return;
    const reason = isTurnNotRunError(error)
      ? `Self-paced loop turn was ${error.reason}`
      : `Self-paced loop turn failed: ${error instanceof Error ? error.message : String(error)}`;
    void this.stopSelfPacedLoop(state.loopId, reason).catch((stopError: unknown) =>
      this.reportBackgroundError(
        stopError instanceof Error ? stopError : new Error(String(stopError)),
        'session-loop',
      ),
    );
    this.reportBackgroundError(
      error instanceof Error ? error : new Error(String(error)),
      'session-loop',
    );
  }

  override async cancelBackgroundTask(taskId: string, reason?: string): Promise<void> {
    if (this.execCtrl.shuttingDown) throw new Error('The session is shutting down.');
    const task = this.getBackgroundTaskManager()?.get(taskId);
    if (task?.metadata?.['sessionLoopSelfPaced'] === true) {
      const loopId = task.metadata['sessionLoopId'];
      if (typeof loopId !== 'string') throw new Error('Self-paced timer has no loop identity.');
      await this.stopSelfPacedLoop(loopId, reason ?? 'Loop timer cancelled');
      return;
    }
    // Admission must stop before any await: an already-fired wake may still be awaiting initialization.
    this.stoppedWakeTaskIds.add(taskId);
    let durableStop = false;
    try {
      // An accepted loop already initialized this session. Do not yield before its synchronous
      // stop write and queue removal: an active turn could drain the queued wake in that gap.
      if (!this.initialized) await this.ensureInitialized();
      const heldTask = this.bgTracker.getHeldSessionLoop(taskId);
      const trackedTask = this.bgTracker.getTask(taskId) ?? heldTask;
      const loopId = trackedTask?.metadata?.['sessionLoopId'];
      if (
        trackedTask?.metadata?.['sessionLoop'] === true &&
        (typeof loopId !== 'string' || !this.pendingLoopCreations.has(loopId))
      ) {
        this.pendingLoopStops.add(taskId);
        this.persistCurrentSession(true);
        durableStop = true;
      }
      this.execCtrl.removePendingWake(taskId);
      this.execCtrl.wakeTaskIds.delete(taskId);
      if (heldTask) this.bgTracker.markHeldSessionLoopCancelled(taskId);
      else await this.bgTracker.cancelTask(taskId, reason);
      const expiryTimer = this.sessionLoopExpiryTimers.get(taskId);
      if (expiryTimer) clearTimeout(expiryTimer);
      this.sessionLoopExpiryTimers.delete(taskId);
    } catch (error) {
      if (!durableStop) this.stoppedWakeTaskIds.delete(taskId);
      throw error;
    } finally {
      // If cancellation failed after the durable tombstone, keep both guards so a later snapshot
      // cannot revive the loop and a stray timer cannot submit another turn.
      if (
        !durableStop ||
        this.bgTracker.getTask(taskId)?.status === 'cancelled' ||
        this.bgTracker.getHeldSessionLoop(taskId)?.status === 'cancelled'
      ) {
        this.pendingLoopStops.delete(taskId);
      }
    }
  }

  override async spawnScheduledWake(input: {
    label: string;
    cronExpression: string;
    agentInstruction: string;
    sessionLoop?: boolean;
    sessionLoopId?: string;
    sessionLoopDefaultPrompt?: boolean;
    sessionLoopFirstAllowedAt?: string;
    sessionLoopExpiresAt?: string;
  }): Promise<IBackgroundTaskState> {
    await this.ensureInitialized();
    this.assertAutonomyAllowed();
    if (!input.sessionLoop) return super.spawnScheduledWake(input);
    this.getSessionOrThrow().assertInputAllowed();
    if (this.sessionLoopsDisabled) throw new Error('Session loops are disabled by the host.');
    if (!this.sessionStore) throw new Error('A session store is required for a resumable loop.');
    if (!input.sessionLoopId) throw new Error('A stable loop ID is required for a resumable loop.');
    const sessionLoopExpiresAt = validatedSessionLoopExpiry(input.sessionLoopExpiresAt, Date.now());
    if (input.sessionLoopFirstAllowedAt !== undefined) {
      const firstAllowedMs = Date.parse(input.sessionLoopFirstAllowedAt);
      if (!Number.isFinite(firstAllowedMs) || firstAllowedMs >= Date.parse(sessionLoopExpiresAt)) {
        throw new Error('Session loop first-fire boundary is invalid or beyond its expiry.');
      }
    }
    this.pendingLoopCreations.add(input.sessionLoopId);
    let task: IBackgroundTaskState | undefined;
    try {
      task = await super.spawnScheduledWake({ ...input, sessionLoopExpiresAt });
      if (task.status !== 'sleeping' && task.status !== 'paused') {
        throw new Error(
          'Loop could not start a resumable timer; retry after capacity is available.',
        );
      }
      this.persistCurrentSession(true, input.sessionLoopId);
      this.armSessionLoopExpiry(task);
      return task;
    } catch (error) {
      // A loop whose creation was not durably acknowledged must not keep firing in this process.
      if (task) await this.cancelBackgroundTask(task.id, 'Loop creation was not acknowledged');
      throw error;
    } finally {
      this.pendingLoopCreations.delete(input.sessionLoopId);
    }
  }

  abort(): void {
    for (const error of this.skillRouter.abortSkillActivations())
      this.reportBackgroundError(error, 'skill-activation');
    // Clearing the WHOLE shared queue is an OWNER-PRINCIPLE-legit cross-driver effect — emit an
    // attributed notice so a co-driver whose queued input was cleared sees why (and every wakeTaskId is freed).
    this.notifyQueueCleared(this.execCtrl.clearPendingQueue(), 'aborted');
    // Deny/cancel every parked prompt so an aborted turn never leaves the enforcer's
    // `await` (or a wrapped tool) hanging — reproduces the TUI's cancel-all-permissions/actions semantics.
    this.promptRegistry.drain();
    this.stopTurn();
  }

  /** Stops the turn that runs now, wherever it is, and the checks of a goal that is starting. */
  private stopTurn(): void {
    this.execCtrl.stopTurn();
    this.goalChecksAbort?.abort();
    this.session?.abort();
  }

  override cancelQueue(): void {
    this.notifyQueueCleared(this.execCtrl.clearPendingQueue(), 'cancelled');
    this.promptRegistry.drain();
  }

  /** Emit an attributed system notice when a whole-queue clear dropped other drivers' input. */
  private notifyQueueCleared(clearedDrivers: TDriverId[], verb: 'aborted' | 'cancelled'): void {
    const others = clearedDrivers.filter((d) => d !== OWNER_DRIVER_ID);
    if (others.length > 0) {
      this.emit(
        'user_message',
        `[remote-control] queued input from ${others.join(', ')} was ${verb} (queue cleared).`,
      );
    }
  }

  shutdown(options: IInteractiveSessionShutdownOptions = {}): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.discardAcceptedAdmission();
    this.execCtrl.shuttingDown = true;
    this.externalEventIngress?.closeAll();
    this.clearAutonomousTimers();
    this.shutdownPromise = (async () => {
      try {
        await this.ensureInitialized();
        this.execCtrl.clearPendingQueue();
        const session = this.session;
        // A prompt still parked fails closed, so the turn that asked can end.
        this.promptRegistry.drain();
        this.stopTurn();
        const moduleShutdownErrors = await this.skillRouter.shutdownModules();
        await this.runtimeTools.drain();
        const preservedSchedules =
          this.sessionStore !== undefined && this.bgTracker.preserveSchedulesForShutdown();
        await this.getBackgroundTaskManager()?.shutdown(options.message ?? 'Session shutdown');
        // After the background tasks, one of which the turn may be waiting for. The record saved below
        // then holds the whole turn, and nothing of it writes to the workspace any more.
        await this.execCtrl.executionClaim.turnEnded;
        this.bgTracker.dispose();
        let worktreeNamed: Promise<boolean> | undefined;
        if (!this.discardedAcceptedAdmission) {
          await this.captureSandboxSnapshot();
          this.persistCurrentSession(preservedSchedules);
          worktreeNamed = this.worktreeNamedAfterSave();
        }
        await session?.shutdown({ reason: options.reason ?? 'other' });
        // The save above does not wait for the jobs to leave their worktrees: a host that gives up on
        // that ends the claim, and with it every later save, so it must cost no more than this one.
        if (await worktreeNamed) this.persistCurrentSession();
        // Shutdown can still write the session log, so keep the record claimed until it finishes.
        // A refusal still standing is saved as a copy and said while listeners still hear it.
        this.recordClaim?.end();
        // Drain before dropping listeners so any prompt still parked at shutdown settles
        // fail-closed (the awaiting checkPermission/tool unblocks) rather than hanging on a cleared emitter.
        this.promptRegistry.drain();
        this.execCtrl.appViews.clear();
        this.listeners.clear();
        if (moduleShutdownErrors.length > 0) {
          throw new AggregateError(moduleShutdownErrors, 'Command module shutdown failed');
        }
      } finally {
        this.recordClaim?.end();
        this.bgTracker.releaseTaskIdReservation();
      }
    })();
    return this.shutdownPromise;
  }

  /**
   * Whether a job in a worktree of its own has that worktree named only after the record saved just
   * now, once every such job has let go of its worktree. `undefined` when there is none to wait for.
   */
  private worktreeNamedAfterSave(): Promise<boolean> | undefined {
    const manager = this.getBackgroundTaskManager();
    if (this.sessionStore === undefined || manager === undefined) return undefined;
    const isNamed = (task: IBackgroundTaskState | undefined): boolean =>
      task?.kind === 'agent' && task.worktreePath !== undefined;
    const unnamed = manager
      .list()
      .filter((task) => task.kind === 'agent' && task.isolation === 'worktree' && !isNamed(task))
      .map((task) => task.id);
    if (unnamed.length === 0) return undefined;
    return Promise.all(unnamed.map((id) => manager.whenReleased(id))).then(() =>
      unnamed.some((id) => isNamed(manager.get(id))),
    );
  }

  /**
   * Ends this session's claim on its record now, whatever its shutdown is still doing: a host that
   * gave up waiting for the shutdown (a bound that timed out) calls this, so the session that claims
   * the id next is not overwritten by a late save of this one. Idempotent; a no-op for a session that
   * persists nothing.
   */
  releaseSessionClaim(): void {
    this.loseRestoredOwnership();
  }

  private loseRestoredOwnership(): void {
    if (this.restoredOwnershipLost) return;
    this.restoredOwnershipLost = true;
    const ids = this.bgTracker.invalidateRestoredSchedules(this.sessionId, () =>
      this.recordClaim?.loseWriter(),
    );
    for (const id of ids) {
      this.stoppedWakeTaskIds.add(id);
      this.execCtrl.wakeTaskIds.delete(id);
    }
    if (this.recordClaim)
      this.execCtrl.failPendingQueue(new Error('Session writer claim was lost.'));
    if (this.recordClaim && this.execCtrl.executing) {
      this.promptRegistry.drain();
      this.stopTurn();
    }
    this.clearAutonomousTimers();
    if (this.recordClaim)
      this.reportBackgroundError(new Error('Session writer claim was lost.'), 'session-claim');
  }

  private admitRestoredWake(entry: IQueuedInput): boolean {
    const id = entry.options.wakeTaskId;
    if (this.restoredOwnershipLost && this.recordClaim) {
      this.execCtrl.turns.fail(entry.turnId, new Error('Session writer claim was lost.'));
      if (id) this.execCtrl.wakeTaskIds.delete(id);
      return false;
    }
    if (!id || !this.bgTracker.requiresWriterForWake(id, this.sessionId)) return true;
    if (!this.restoredOwnershipLost && this.recordClaim?.holdsWriter(this.sessionId) === true)
      return true;
    this.loseRestoredOwnership();
    this.execCtrl.turns.fail(entry.turnId, new Error('Session writer claim was lost.'));
    this.execCtrl.wakeTaskIds.delete(id);
    return false;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Resolves once initialization has finished — the session is then saved, so it is listed — and
   * rejects with the reason if it failed. A host waits on it before making this session current.
   */
  async whenInitialized(): Promise<void> {
    await this.ensureInitialized();
    this.getSessionOrThrow();
  }

  /** Passive, content-free host observation; never registers an answering prompt listener. */
  getLocalActivityStatus(): 'working' | 'needs-input' | 'idle' | undefined {
    if (!this.initialized || this.execCtrl.shuttingDown) return undefined;
    if (this.promptRegistry.pendingCount > 0) return 'needs-input';
    return this.execCtrl.executing ? 'working' : 'idle';
  }

  getAutoCompactThresholdSource(): TAutoCompactThresholdSource {
    return this.autoCompactThresholdSource;
  }

  getAutoCompactThreshold(): number | false {
    return this.getSessionOrThrow().getAutoCompactThreshold();
  }
  getSession(): Session {
    return this.getSessionOrThrow();
  }

  /**
   * The ONE way a preset field reaches the live prompt — recompose from the tracked context entries
   * plus the override. No-op before init. Persona and self-verification share it: separate
   * copies are how the next preset field diverges.
   */
  private rebuildLivePrompt(overrides: TLivePromptOverrides): void {
    if (this.rebuildSystemMessage === null) return;
    const agents = this.agentsFileEntries.map((e) => e.content).join('\n\n');
    const notes = this.projectNotesFileEntries.map((e) => e.content).join('\n\n');
    const rebuilt = this.rebuildSystemMessage(agents, notes, overrides);
    this.getSessionOrThrow().updateSystemMessage(rebuilt.message, rebuilt.manifest);
  }

  applyPersona(persona: string): void {
    this.rebuildLivePrompt({ persona });
  }

  getActiveOutputStyleId(): string {
    return this.activeOutputStyleId;
  }

  applyOutputStyle(style: IOutputStylePrompt): void {
    this.activeOutputStyleId = style.id;
    this.rebuildLivePrompt({ outputStyle: style });
  }

  applySelfVerification(enabled: boolean): void {
    this.rebuildLivePrompt({ selfVerification: enabled });
  }

  applyResponseLanguage(language: string): void {
    this.rebuildLivePrompt({ language });
  }

  applyPresetSystemPrompt(text: string): void {
    this.rebuildLivePrompt({ presetSystemPrompt: text });
  }

  /**
   * Re-apply a preset's command-module selection to the live session by delegating to
   * the skill router, which re-filters the session-start module set and rebuilds the executor.
   * Returns any `enabled`/`disabled` names that matched no live command module so the
   * `/preset` command can surface them as a non-fatal notice.
   */
  applyCommandModuleSelection(
    enabled: readonly string[] | undefined,
    disabled: readonly string[] | undefined,
  ): readonly IUnknownCommandModuleName[] {
    return this.skillRouter.reapplyCommandModuleSelection(enabled, disabled);
  }

  getAgentJobCapability(): IAgentJobHostContext {
    return this;
  }

  /**
   * The command "ask the user" port, or undefined when no interactive surface can answer
   * (headless/automation) — a command must treat absence as "no human available", never a silent
   * guess. The model-invocation guard lives in {@link createUserInteractionPort}.
   *
   * The framework's ask default is always defined, so PRESENCE is gated on the live
   * `ask_request` listener count (evaluated per call — the port is rebuilt each call). Zero subscribed
   * surfaces ⇒ `undefined`, preserving the load-bearing headless "no-human ⇒ proceed" contract
   * (`/exit` exits, `/clear` clears); a subscribed TUI/WS/WebRTC surface ⇒ a live port. This is
   * orthogonal to the tool `setAskHandler` seam, which stays always-present (fail-closed on zero listeners).
   */
  getUserInteraction(): IUserInteraction | undefined {
    if ((this.listeners.get('ask_request')?.size ?? 0) === 0) return undefined;
    return createUserInteractionPort(this.askHandler, () => this.getCommandInvocationSource());
  }

  /**
   * Answer a pending `permission_request` by id (any attached surface; first resolve wins,
   * later resolves for a settled id are no-ops). Idempotent and safe for an unknown/settled id.
   */
  resolvePermission(
    id: string,
    result: TPermissionResultValue,
    answererDriverId?: TDriverId,
  ): void {
    // A LOCAL answer (no explicit id) is the owner; a remote transport injects its bound id.
    this.promptRegistry.resolvePermission(id, result, answererDriverId ?? OWNER_DRIVER_ID);
  }

  /** Answer a pending `ask_request` by id (see {@link resolvePermission}). Optional `answererDriverId` attributes the answer. */
  resolveAsk(id: string, response: TActionResponse, answererDriverId?: TDriverId): void {
    this.promptRegistry.resolveAsk(id, response, answererDriverId ?? OWNER_DRIVER_ID);
  }

  /** See {@link SessionTerminalHandoffGate}. */
  canHandoffTerminal(): boolean {
    return this.terminalHandoffGate.canHandoffTerminal();
  }

  /** See {@link SessionTerminalHandoffGate}. */
  runWithTerminal<T>(fn: () => Promise<T>): Promise<T> {
    return this.terminalHandoffGate.runWithTerminal(fn);
  }

  /**
   * Write a COPY of this conversation under a fresh id and a distinct name. The copy
   * carries the messages, the assembled system message, the tool schemas and the transcript; it
   * drops what the startup `--fork-session` drops. This session is untouched — the caller (`/fork`)
   * starts the background job that resumes the copy, and attaching to it later is a view switch,
   * never a merge back.
   */
  async forkSession(input: { name?: string } = {}): Promise<{ sessionId: string; name: string }> {
    await this.ensureInitialized();
    this.getSessionOrThrow().assertInputAllowed();
    const session = this.getSessionOrThrow();
    if (!this.sessionStore) {
      throw new Error('Cannot fork: this session has no session store to write the copy to.');
    }
    return writeForkedSessionRecord({
      source: session,
      fullHistory: () => this.getFullHistory(),
      sessionStore: this.sessionStore,
      requestedName: input.name,
      sourceName: this.sessionName,
      sourceId: session.getSessionId(),
      cwd: this.getCwd(),
    });
  }

  /**
   * `/cd`: check the move, copy the conversation for the target, and hand both to the
   * host, which starts the session there. This session is never re-rooted.
   */
  async moveWorkspace(requestedPath: string): Promise<string> {
    await this.ensureInitialized();
    const adapter = this.getCommandHostAdapters().workspace;
    if (!adapter) {
      throw new Error('Moving to another directory is not available in this environment.');
    }
    if (this.workspaceMovePending)
      throw new Error('A move to another directory is already under way.');
    // The move carries the conversation as a saved record; a session that saves nothing has no way
    // to bring it along, and writing one anyway would break the promise it was started with.
    if (!this.sessionStore) {
      throw new Error('This session does not save its conversation, so it cannot move it.');
    }
    const session = this.getSessionOrThrow();
    session.assertInputAllowed();
    const liveTasks = (this.getBackgroundTaskManager()?.list() ?? []).filter(
      (task) => !['completed', 'failed', 'cancelled'].includes(task.status),
    );
    const request = prepareWorkspaceMove({
      requestedPath,
      workspace: this.workspace,
      executing: this.execCtrl.executing,
      liveBackgroundTasks: liveTasks.length,
      permissionMode: session.getPermissionMode(),
      rules: session.getPermissionRules(),
      host: this.frameworkHost,
      source: {
        getHistory: () => session.getHistory(),
        getSystemMessage: () => session.getSystemMessage(),
        getSystemPromptManifest: () => session.getSystemPromptManifest(),
        getToolSchemas: () => session.getToolSchemas(),
        getFullHistory: () => this.getFullHistory(),
      },
      // An unnamed conversation is named after where it goes; the host keeps the name unique.
      sessionName: this.sessionName ?? '',
    });
    const named = request.record.name
      ? request
      : { ...request, record: { ...request.record, name: basenamePath(request.targetCwd) } };
    this.persistCurrentSession();
    this.workspaceMovePending = true;
    try {
      await adapter.move(named);
    } catch (error) {
      this.workspaceMovePending = false;
      throw error;
    }
    return `Moving to ${request.targetCwd}${request.restricted ? ' (restricted)' : ''}...`;
  }

  setAutoCompactThreshold(
    threshold: TAutoCompactThreshold,
    source: TAutoCompactThresholdSource = 'session',
  ): void {
    this.getSessionOrThrow().setAutoCompactThreshold(threshold);
    this.autoCompactThresholdSource = source;
    this.emit('context_update', this.getContextState());
    this.persistCurrentSession();
  }

  private readonly assertManagedRestartWriter = (sessionId: string): void => {
    if (
      this.pendingAcceptedAdmission !== undefined ||
      !this.recordClaim?.canSave() ||
      !this.recordClaim.holdsWriter(sessionId)
    )
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        'Managed restart requires the active session writer claim',
      );
  };

  private invalidateManagedContinuationForWorkspaceChange(): void {
    const session = this.getSessionOrThrow();
    if (session.isRunning() && isManagedRunProvider(session.getExecutionProvider()))
      throw new SessionBusyError('Cannot rewind the workspace while a managed turn is running');
    session.endManagedContinuation('workspace-rewound');
  }

  /**
   * Give up every unfinished managed execution, so the session accepts input again. User-only: it
   * discards an execution whose effects cannot be confirmed, and says so.
   */
  async abandonUnresolvedExecutions(): Promise<IAbandonedExecutions> {
    await this.ensureInitialized();
    const abandoned = await this.getSessionOrThrow().abandonUnresolvedExecutions();
    if (abandoned.executionIds.length > 0) this.persistCurrentSession();
    return abandoned;
  }

  clearConversationHistory(): void {
    const session = this.getSessionOrThrow();
    session.clearHistory();
    this.histTracker.clearHistory();
    this.execCtrl.appViews.clear();
    this.persistCurrentSession();
    this.emit('context_update', this.getContextState());
    this.emit('history_cleared'); // Broadcast — every surface refreshes its transcript
  }

  /**
   * Replaces matched text in the conversation, its display history and the session name, keeping
   * every message, id and tool-call pairing, then saves and tells surfaces to re-read. Only an idle
   * session is rewritten: `busy` while a turn runs, input waits, or an execution awaits recovery,
   * since a running turn would keep appending the text it just read; a compaction holds the
   * session's turn claim, so it counts as running. The system prompt and background state are left
   * as they are. A failed save leaves memory redacted and the disk unchanged (the next save writes
   * the clean state) and the error reaches the caller; a pending recovery save raises rather than
   * returning `busy`.
   */
  redactConversation(redact: TTextRedactor): 'redacted' | 'unchanged' | 'busy' {
    const session = this.getSessionOrThrow();
    if (this.hasTurnWorkInFlight(session)) return 'busy';
    const messages = redactSessionContent(session.getHistory(), redact);
    const tracked = this.histTracker.getState();
    const display = redactSessionContent(tracked.history, redact);
    const name = this.sessionName === undefined ? undefined : redact(this.sessionName);
    const nameChanged = name !== this.sessionName;
    if (!messages.changed && !display.changed && !nameChanged) return 'unchanged';
    session.clearHistory();
    for (const message of messages.value) session.injectRawMessage(message);
    session.syncContextFromHistory();
    this.histTracker.clearHistory();
    this.histTracker.restoreState({ ...tracked, history: display.value });
    this.sessionName = name;
    try {
      this.persistCurrentSession(true);
    } finally {
      this.emit('context_update', this.getContextState());
      this.emit('history_rewritten');
    }
    return 'redacted';
  }

  getName(): string | undefined {
    return this.sessionName;
  }

  /** The one status read every client renders beside the conversation. */
  getStatusSnapshot(): ISessionStatusSnapshot {
    const session = this.getSessionOrThrow();
    let workspace: { name: string; path: string } | undefined;
    try {
      const cwd = this.getCwd();
      workspace = { name: basenamePath(cwd), path: cwd };
    } catch {
      // allow-fallback: a session with no cwd set yet reports no workspace, not a thrown status read.
      workspace = undefined;
    }
    return {
      sessionId: session.getSessionId(),
      ...(this.sessionName !== undefined ? { sessionName: this.sessionName } : {}),
      model: session.getModelId(),
      permissionMode: session.getPermissionMode(),
      effort: session.getModelEffort(),
      context: session.getContextState(),
      // How a goal ended before this session was resumed is on record, not work in progress.
      goal: this.getGoalState() === this.endedBeforeResume ? null : this.getGoalState(),
      capabilities: session.getExecutionCapabilities(),
      ...(this.setupRequired ? { setupRequired: true } : {}),
      ...(workspace !== undefined ? { workspace } : {}),
    };
  }

  /**
   * The models a client's model menu may switch to, grouped by configured provider
   * profile. Reads the same merged settings and `providerDefinitions` `/provider switch` and
   * `/model` already read, so the GUI's list and what `/model <id>` accepts never drift apart.
   */
  listModels(): IModelListSnapshot {
    const merged = readMergedProviderSettings(this.userSettingsSources);
    const session = this.getSessionOrThrow();
    return buildModelListSnapshot(
      merged.providers,
      merged.currentProvider,
      session.getModelId(),
      this.providerDefinitions,
      this.orgPolicy?.allowedProviders,
    );
  }

  /**
   * {@link ICommandHostSetupState}: whether THIS session is still running the placeholder
   * provider. `/provider add` reads this (never settings) to decide hot-swap vs. restart, because a
   * settings-inferred "no `currentProvider`" is also true of an ordinary env-default session that was
   * never in setup mode.
   */
  isSetupRequired(): boolean {
    return this.setupRequired;
  }

  attachTransport(transport: ITransportAdapter<IInteractiveSession>): void {
    transport.attach(this);
  }

  setName(name: string): void {
    const refusal = this.session && this.recordClaim?.noLongerSaved(this.session.getSessionId());
    if (refusal) throw refusal;
    if (this.sessionStore && this.session) {
      let id: string;
      try {
        id = this.getSessionOrThrow().getSessionId();
      } catch {
        this.sessionName = name; // Session not initialized yet — nothing on disk to rename.
        return;
      }
      // The store outcome is NOT swallowed. It stays outside the try above, which guards only
      // session initialization: inside it, a record this build cannot read would make the rename a
      // silent no-op.
      persistSessionRename(this.sessionStore, id, name);
    }
    this.sessionName = name;
  }

  private getBackgroundTaskManager(): IBackgroundTaskManager | undefined {
    if (!this.session) return undefined;
    return (
      retrieveSessionBackgroundTaskManager(this.session) ??
      retrieveAgentToolDeps(this.session)?.backgroundTaskManager
    );
  }

  /**
   * Surface an error that happened OUTSIDE the turn boundary (background task, catalog
   * refresh, persistence, un-caught promise) into the conversation. The entry
   * carries `metadata.kind: 'error'` so transports render it as a styled error block, and the
   * 'error' event drives transport error state. The session stays fully usable.
   */
  reportBackgroundError(error: Error, source = 'background'): void {
    const message = humanizeApiError(error, this.providerErrorGuidance);
    this.histTracker.append(
      messageToHistoryEntry(
        createSystemMessage(`Error: ${message}`, { metadata: { kind: 'error', source } }),
      ),
    );
    this.emit('error', error);
  }

  private async captureSandboxSnapshot(): Promise<void> {
    if (!this.sandboxClient?.snapshot) return;
    try {
      this.sandboxSnapshotId = await this.sandboxClient.snapshot();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.histTracker.append(
        messageToHistoryEntry(createSystemMessage(`Sandbox snapshot error: ${err.message}`)),
      );
      this.emit('error', err);
    }
  }

  /** Whether a turn runs, input waits, or an execution awaits recovery: the record is still changing. */
  private hasTurnWorkInFlight(session: Session): boolean {
    return (
      this.execCtrl.executing ||
      session.isRunning() ||
      this.promptRegistry.pendingCount > 0 ||
      this.execCtrl.pendingCount() > 0 ||
      session.getPendingExecution() !== undefined
    );
  }

  /**
   * Saves this session's record durably, or throws. It is for a host that has closed its admission
   * and is about to stop: a session still working, or over a store that cannot confirm that the
   * record is flushed, leaves nothing to rely on, so it refuses instead of saving. Background agent
   * jobs count as working because they ask a model for as long as they run, though no turn does.
   */
  checkpointDurable(): void {
    const session = this.session;
    if (!this.initialized || session === null) {
      throw new Error('A session that has not started cannot be checkpointed.');
    }
    if (
      this.hasTurnWorkInFlight(session) ||
      this.listBackgroundTasks().some(
        (task) =>
          task.kind === 'agent' &&
          (task.status === 'queued' ||
            task.status === 'running' ||
            task.status === 'waiting_permission'),
      )
    ) {
      throw new Error('A session that is still working cannot be checkpointed.');
    }
    this.persistCurrentSession(true, undefined, undefined, false, true);
  }

  private persistCurrentSession(
    strict = false,
    acceptedLoopId?: string,
    loopStateOverride?: readonly ISessionLoopState[],
    restoreTransaction = false,
    durable = false,
  ): void {
    if (!this.sessionStore || !this.session) {
      if (strict) {
        throw new Error(
          durable
            ? 'A session store is required for a durable checkpoint.'
            : 'A session store is required for a resumable loop.',
        );
      }
      return;
    }
    // A session that gave up its claim, or stopped saving its id, writes nothing more under it.
    const refusal = this.recordClaim?.noLongerSaved(this.session.getSessionId());
    if (refusal !== undefined) {
      if (strict) throw refusal;
      return;
    }
    const state = this.stateForSave(strict, acceptedLoopId, loopStateOverride);
    persistSession(
      this.sessionStore,
      this.session,
      state.sessionName,
      state.cwd,
      state.history,
      state.backgroundState,
      state.memoryState,
      state.skillActivationState,
      state.contextReferenceState,
      { snapshotId: state.sandboxSnapshotId },
      state.goalState,
      state.planState,
      state.activeBranchState,
      strict,
      state.sessionLoops,
      this.reportRefusedSave,
      restoreTransaction,
      durable,
    );
  }

  /** Everything of this session's own state a save of its record carries. */
  private stateForSave(
    strict: boolean,
    acceptedLoopId?: string,
    loopStateOverride?: readonly ISessionLoopState[],
  ): ISessionStateForSave {
    const bgState = this.bgTracker.getState();
    const histState = this.histTracker.getState();
    const goalState = this.goalController.getState();
    const planState = this.planController.getState();
    // Persist the active branch pointer so a branch survives --resume.
    const activeBranchState = this.histTracker.getActiveBranchPointer();
    const sessionLoops = loopStateOverride ?? this.selfPacedLoops.snapshotForOrdinarySave();
    return {
      ...(this.sessionName !== undefined ? { sessionName: this.sessionName } : {}),
      cwd: this.workspace.cwd,
      history: histState.history,
      backgroundState: {
        tasks: bgState.tasks
          .filter((task) => {
            const loopId = task.metadata?.['sessionLoopId'];
            return (
              typeof loopId !== 'string' ||
              !this.pendingLoopCreations.has(loopId) ||
              (strict && loopId === acceptedLoopId)
            );
          })
          .map((task) =>
            this.pendingLoopStops.has(task.id) ? { ...task, status: 'cancelled' as const } : task,
          ),
        events: bgState.taskEvents,
        groups: bgState.groups,
        groupEvents: bgState.groupEvents,
      },
      memoryState: {
        events: histState.memoryEvents,
        usedReferences: histState.usedMemoryReferences,
      },
      skillActivationState: { events: histState.skillActivationEvents },
      contextReferenceState: { references: histState.contextReferences },
      ...(this.sandboxSnapshotId !== undefined
        ? { sandboxSnapshotId: this.sandboxSnapshotId }
        : {}),
      ...(goalState !== null ? { goalState } : {}),
      ...(planState !== null ? { planState } : {}),
      ...(activeBranchState !== undefined ? { activeBranchState } : {}),
      ...(sessionLoops !== undefined ? { sessionLoops } : {}),
    };
  }

  /**
   * Whether a new turn may start. One that cannot be recorded is refused, and a save the locked keys
   * refused is tried first (a turn in progress records itself; one queued behind it is admitted as
   * before) — see `SessionRecordClaim.admitTurn`.
   */
  private admitInput(): void {
    const session = this.getSessionOrThrow();
    this.recordClaim?.admitTurn(
      session.getSessionId(),
      this.execCtrl.executing ? undefined : () => session.checkpoint(),
    );
    session.assertInputAllowed();
  }

  /** Refuses new autonomous work (a goal, a loop, a schedule) once this session no longer saves its id. */
  private assertAutonomyAllowed(): void {
    const refusal = this.recordClaim?.noLongerSaved(this.getSessionOrThrow().getSessionId());
    if (refusal !== undefined) throw refusal;
  }

  /**
   * Assign an autonomous goal and begin pursuing it. The agent takes follow-up turns
   * on its own until it signals the goal satisfied or a bound fires (max iterations, no-progress,
   * or {@link cancelGoal}). With `requirements`, that signal only asks the host to verify them, and
   * the goal ends satisfied when they hold. Returns the seeded goal state. Throws on an empty
   * objective, or on requirements this host cannot verify.
   */
  async setGoal(objective: string, options: IGoalStartOptions = {}): Promise<IGoalState> {
    const leave = this.enterActivity();
    try {
      await this.ensureInitialized();
      this.assertAutonomyAllowed();
      // The new goal takes the place of any other at once, so nothing the other still had scheduled
      // runs while the source is read.
      const previous = this.goalController.getState();
      const started = this.goalController.start(objective, options);
      const { prompt } = started;
      const goal = started.goal.requirements
        ? await this.recordGoalStart(started.goal, started.goal.requirements, previous)
        : started.goal;
      this.emit('goal_event', { type: 'goal_started', goal });
      this.persistCurrentSession();
      this.scheduleGoalTurn(prompt, goal);
      return goal;
    } finally {
      leave?.();
    }
  }

  /**
   * Reads the source a goal with requirements starts from. A goal this host or this checkout cannot
   * verify is refused before it costs a turn, and the goal it would have replaced is put back.
   */
  private async recordGoalStart(
    goal: IGoalState,
    requirements: IGoalRequirements,
    previous: IGoalState | null,
  ): Promise<IGoalState> {
    const abort = new AbortController();
    this.goalChecksAbort = abort;
    try {
      const reading = await this.createGoalCheckPort().readSource(
        abort.signal,
        goal.startedSettings,
      );
      const problem = requirements.commit ? commitStartProblem(reading) : undefined;
      if (problem !== undefined) throw new Error(problem);
      const recorded = this.goalController.recordStart(goal.id, reading.source, reading.settings);
      if (recorded === null) throw new Error('The goal was cancelled before it started.');
      return recorded;
    } catch (error) {
      const current = this.goalController.getState();
      if (current?.id === goal.id && current.status === 'active') {
        this.goalController.restore(previous);
        this.resumeGoalIfActive();
      }
      throw error;
    } finally {
      this.goalChecksAbort = undefined;
    }
  }

  /**
   * Throws when the repository no longer has the git settings the goal started with. Asked before the
   * host does anything more with a goal that has ended, since other turns may have run meanwhile.
   */
  async confirmGoalSettings(signal: AbortSignal): Promise<void> {
    const settings = this.goalController.getState()?.startedSettings;
    if (settings !== undefined) await this.createGoalCheckPort().readSource(signal, settings);
  }

  /** The current goal state, or `null` when no goal has been set. */
  getGoalState(): IGoalState | null {
    return this.goalController.getState();
  }

  /** Cancel an in-flight goal. Returns the stopped state, or `null` when none is active. */
  cancelGoal(): IGoalState | null {
    const stopped = this.goalController.cancel();
    if (stopped) {
      this.emit('goal_event', { type: 'goal_stopped', goal: stopped });
      this.persistCurrentSession();
    }
    return stopped;
  }

  /**
   * Start a plan — draft it (phase `planning`) for review. Establishes the existing
   * `plan` permission mode so drafting is genuinely read-only (the mutation block), making the
   * "read-only until approved" contract true regardless of the mode the session was in.
   * {@link approvePlan} flips to `acceptEdits`. Returns the seeded artifact; throws on empty objective.
   */
  async setPlan(objective: string, steps: readonly string[] = []): Promise<IPlanArtifact> {
    await this.ensureInitialized();
    const session = this.getSessionOrThrow();
    const plan = this.planController.start(objective, steps);
    session.setPermissionMode('plan'); // drafting is read-only until approved
    this.emit('plan_event', { type: 'plan_created', plan });
    this.persistCurrentSession();
    return plan;
  }

  /** The current plan artifact, or `null` when no plan has been started. */
  getPlanState(): IPlanArtifact | null {
    return this.planController.getState();
  }

  /**
   * Approve the current plan. The controller decides the mode flip (`plan → acceptEdits`); THIS
   * method applies it via `setPermissionMode` — the controller never does. Approving auto-applies
   * edits while shell stays per-call confirmed (`RISK_CLASS_POLICY.acceptEdits`).
   */
  approvePlan(): IPlanArtifact {
    const session = this.getSessionOrThrow(); // fail fast before mutating controller phase
    if (this.planController.getState()?.phase === 'planning') {
      this.planController.requestApproval();
    }
    const decision = this.planController.approve();
    session.setPermissionMode(decision.nextMode);
    this.emit('plan_event', { type: 'plan_approved', plan: decision.plan });
    this.persistCurrentSession();
    return decision.plan;
  }

  /** Revert the plan to drafting, returning permission mode to `plan`. */
  revertPlan(): IPlanArtifact {
    const session = this.getSessionOrThrow(); // fail fast before mutating controller phase
    const decision = this.planController.revert();
    session.setPermissionMode(decision.nextMode);
    this.emit('plan_event', { type: 'plan_reverted', plan: decision.plan });
    this.persistCurrentSession();
    return decision.plan;
  }

  /** Schedule the next goal-driven turn via the wakeup primitive. */
  private scheduleGoalTurn(prompt: string, goal: IGoalState): void {
    if (this.execCtrl.shuttingDown) return;
    const wakeId = this.goalWakeId(goal);
    // The model gets the full instruction; every surface shows one line naming the goal —
    // the same split a self-paced `/loop` iteration makes between its prompt and its display.
    const display = `Goal: ${goal.objective} (iteration ${goal.iterations + 1} of ${goal.maxIterations})`;
    // A wake runs only while this is still the goal's current iteration: a goal cancelled, replaced
    // or advanced meanwhile wants no such turn.
    const wanted = (): boolean => {
      const current = this.goalController.getState();
      return (
        current?.status === 'active' &&
        current.id === goal.id &&
        current.iterations === goal.iterations
      );
    };
    // Defer past the current turn's finalization so the wakeup is not coalesced away and the
    // just-completed turn's bookkeeping (executing flag, wake ids) has settled.
    setTimeout(() => {
      if (wanted()) this.admitWakeup(prompt, wakeId, display, wanted);
    }, 0);
  }

  private goalWakeId(goal: IGoalState): string {
    return `goal:${goal.id}:${goal.iterations}`;
  }

  private createGoalCheckPort(): IGoalCheckPort {
    const create = this.frameworkHost.createGoalCheckPort;
    if (create === undefined) {
      throw new Error("This host cannot run a goal's checks, so the goal cannot be verified here.");
    }
    return create({
      cwd: this.getCwd(),
      sessionId: this.sessionId,
      ...(this.sandboxClient !== undefined ? { sandboxClient: this.sandboxClient } : {}),
      ...(this.commandHookShell !== undefined ? { shellExecutable: this.commandHookShell } : {}),
    });
  }

  /**
   * Advance the goal loop as its own turn ends, while the turn still holds the session: only the turn
   * of the current goal's current iteration counts, never a person's message or another goal's turn.
   * Answers `'interrupted'` when the goal's checks were stopped, which leaves the goal unfinished.
   */
  private async finalizeGoalIteration(
    wakeId: string,
    result: IExecutionResult,
  ): Promise<'interrupted' | undefined> {
    const current = this.goalController.getState();
    if (current?.status !== 'active' || wakeId !== this.goalWakeId(current)) return undefined;
    const reported = this.goalController.onTurnComplete(result);
    const decision =
      reported?.action === 'verify' ? await this.verifyReportedGoal(reported) : reported;
    if (decision === 'interrupted') return decision;
    if (!decision || decision.action === 'verify') return undefined;
    this.persistCurrentSession();
    // Announced after the turn itself is: whoever hears that the goal ended has its last reply.
    setTimeout(() => {
      this.emit('goal_event', {
        type: decision.action === 'continue' ? 'goal_progress' : 'goal_stopped',
        goal: decision.goal,
      });
    }, 0);
    if (decision.action === 'continue') this.scheduleGoalTurn(decision.prompt, decision.goal);
    return undefined;
  }

  /** Runs the host's verification of a goal reported satisfied, and says what it found. */
  private async verifyReportedGoal({
    goal,
    requirements,
  }: Extract<TGoalDecision, { action: 'verify' }>): Promise<TGoalDecision | 'interrupted' | null> {
    // Checks can take minutes; what the turn did is on record before they start.
    this.persistCurrentSession();
    if (this.execCtrl.turnStopped) return 'interrupted';
    const abort = new AbortController();
    this.goalChecksAbort = abort;
    try {
      const verification = await verifyGoal(this.createGoalCheckPort(), {
        requirements,
        iteration: goal.iterations,
        ...(goal.startedFrom !== undefined ? { startedFrom: goal.startedFrom } : {}),
        ...(goal.startedSettings !== undefined ? { startedSettings: goal.startedSettings } : {}),
        signal: abort.signal,
      });
      this.histTracker.append(
        messageToHistoryEntry(createSystemMessage(formatGoalVerification(verification))),
      );
      return this.goalController.onVerified(goal.id, verification);
    } catch (error) {
      if (!abort.signal.aborted) throw error;
      return 'interrupted';
    } finally {
      this.goalChecksAbort = undefined;
    }
  }

  /** After a resume, continue pursuing a restored active goal once initialized. */
  private resumeGoalIfActive(): void {
    const goal = this.goalController.getState();
    if (!goal || goal.status !== 'active') return;
    // Route a detached init/goal-resume rejection to reportBackgroundError rather than dropping it.
    void this.ensureInitialized()
      .then(() => {
        if (this.goalController.getState() !== goal || this.execCtrl.shuttingDown) return;
        this.scheduleGoalTurn(buildGoalContinuationPrompt(goal), goal);
      })
      .catch((error) =>
        this.reportBackgroundError(
          error instanceof Error ? error : new Error(String(error)),
          'goal-resume',
        ),
      );
  }

  async switchProvider(profileName: string): Promise<void> {
    const session = this.getSessionOrThrow();
    const { settings, provider } = await resolveUserSettingsProviderSwitchAsync(
      profileName,
      this.providerDefinitions,
      this.userSettingsSources,
      this.providerEnvironment,
      this.resolveProviderCredential,
    );
    // The Session decides whether it may adopt the provider. One it refuses is never used, so it is
    // closed here: the provider was built for this switch and nothing else holds it.
    let adopted: TExecutionProvider = provider;
    try {
      // A real provider resolved — whether this switch came from `/provider switch` (already
      // configured, a no-op here) or from the setup flow's own hot-swap onto the first profile ever
      // added, the session is no longer waiting on setup.
      if (this.modelFallback === undefined) {
        session.swapProvider(provider, settings.model);
        this.setupRequired = false;
        return;
      }
      // The chain belongs to the session, not to the profile it started on: it is read again with the
      // new profile as primary, under the same policy, so a switch never silently drops it.
      const { entries, options } = this.modelFallback;
      const applied = applyModelFallback({
        provider: modelStepProvider(provider, 'a model fallback chain'),
        entries,
        settings: readMergedProviderSettings(this.userSettingsSources),
        primary: { profile: profileName, config: settings },
        providerDefinitions: this.providerDefinitions,
        ...(this.resolveProviderCredential !== undefined && {
          resolveCredential: this.resolveProviderCredential,
        }),
        ...(this.providerEnvironment !== undefined && { environment: this.providerEnvironment }),
        ...(this.orgPolicy?.allowedProviders !== undefined && {
          allowedProviders: this.orgPolicy.allowedProviders,
        }),
        providerOptions: options,
      });
      adopted = applied.provider;
      session.swapProvider(applied.provider, settings.model);
      this.setupRequired = false;
      for (const notice of applied.notices) {
        this.histTracker.append(messageToHistoryEntry(createSystemMessage(notice)));
      }
    } catch (error) {
      await adopted.close?.();
      throw error;
    }
  }

  /** After the command runs, the HOST applies its host actions via
   * {@link applyCommandHostActions} and emits requester-routed `ui_intent` events. */
  override async executeCommand(
    name: string,
    args: string,
    source: TCommandInvocationSource = 'user',
    originDriverId?: TDriverId,
    locality?: TCommandSurfaceLocality,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ICommandResult | null> {
    // A command cannot be told apart by whether it asks a model something, so one a person or a
    // client starts holds the host admission until it settles. One a model starts runs inside a
    // turn that already holds it.
    const leave = source === 'model' ? undefined : this.enterActivity();
    try {
      return await this.executeAdmittedCommand(
        name,
        args,
        source,
        originDriverId,
        locality,
        options,
      );
    } finally {
      leave?.();
    }
  }

  private async executeAdmittedCommand(
    name: string,
    args: string,
    source: TCommandInvocationSource,
    originDriverId?: TDriverId,
    locality?: TCommandSurfaceLocality,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ICommandResult | null> {
    if (this.orgPolicy?.blockedCommands?.includes(name)) {
      return {
        message: formatOrgPolicyViolationMessage(
          `Command /${name} is blocked by your organization policy.`,
          this.orgPolicy.adminContact,
        ),
        success: false,
      };
    }
    // `/goal cancel` is a CONTROL action, not an ordinary command — like abort or
    // cancel-queue, it must work WHILE the goal's own turn is running, exactly when a runaway goal
    // needs stopping (the base class's mid-turn gate below would otherwise refuse it with "Another
    // prompt or command is already running"). Cancel the goal FIRST, so the still-running turn's
    // `finalizeGoalIteration` sees it inactive and schedules no further iteration, THEN abort the
    // turn. A goal cancel with no active goal, or any other command, keeps the unchanged refusal.
    if (
      name === 'goal' &&
      isGoalCancelVerb(args) &&
      this.execCtrl.executing &&
      this.goalController.isActive()
    ) {
      const stopped = this.cancelGoal();
      this.abort();
      this.statusPush.push();
      return stopped
        ? { message: `Goal cancelled: ${stopped.objective}`, success: true }
        : { message: 'No active goal to cancel.', success: false };
    }
    // `/loop stop <id>` is a CONTROL action too — it must reach the loop mid-turn, since a
    // runaway loop is exactly when stopping it matters (the base class's mid-turn gate below would
    // otherwise refuse it with "Another prompt or command is already running"). Unlike
    // `/goal cancel`, this does NOT abort the running turn: `stopSelfPacedLoop` and
    // `cancelBackgroundTask` (the command's own logic, reached the ordinary way below) let an
    // already-running turn finish — only its FUTURE iterations stop. Any other `/loop` invocation,
    // or a "stop" with no turn running, goes through that gate.
    const bypassMidTurnGate = name === 'loop' && isLoopStopVerb(args) && this.execCtrl.executing;
    const result = bypassMidTurnGate
      ? await this.skillRouter.executeCommand(name, args, source, originDriverId, locality, options)
      : await super.executeCommand(name, args, source, originDriverId, locality, options);
    if (result === null) return null;
    if (result.data?.['pluginRegistryReloaded'] === true && source !== 'model') {
      this.pluginSkills = this.loadPluginSkills();
      this.skillRouter.replacePluginSkills(this.pluginSkills);
      const activation = this.skillRouter.commandExecutor.getSemanticRoles().skillActivation;
      this.rebuildLivePrompt({
        skills:
          activation && this.skillRouter.commandExecutor.isModelInvocable(activation)
            ? this.skillRouter
                .listSkills()
                .filter((skill) => skill.modelInvocable)
                .map((skill) => ({ name: skill.name, description: skill.description }))
            : [],
      });
    }
    const application = await applyCommandHostActions(result, {
      getAdapters: () => this.getCommandHostAdapters(),
      invocationSource: source,
      orgPolicy: this.orgPolicy,
      switchProvider: (profileName) => this.switchProvider(profileName),
      moveWorkspace: (path) => this.moveWorkspace(path),
      applyOutputStyle: (style) => this.applyOutputStyle(style),
      renameSession: (newName) => {
        this.setName(newName);
        this.emit('session_renamed', { name: newName }); // all surfaces update their titles
      },
    });
    emitUiIntentEvents(
      application.uiIntents,
      resolveUiIntentRequester(source, originDriverId, this.execCtrl.activeDriverId),
      (event) => this.emit('ui_intent', event),
    );
    this.statusPush.push();
    return application.result;
  }
}
