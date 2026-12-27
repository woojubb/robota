import { decodeInteractiveSessionRecord } from './session-record-codec/index.js';
import { assertSynchronousCheckpoint } from './synchronous-checkpoint.js';
import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';
import {
  TRUST_TO_MODE,
  ObservableEventService,
  PROVIDER_CALL_EVENTS,
  PROVIDER_FALLBACK_EVENTS,
  ExecutionRecoveryError,
  ExecutionSuspendedError,
  ManagedTurnRefusedError,
  isManagedRunProvider,
  isUniversalValueEqual,
  requireCapability,
  resolveContextWindow,
  BackgroundHooks,
} from '@robota-sdk/agent-core';

import { SessionBase } from './session-base.js';
import {
  createManagedRestartCheckpoint,
  verifyManagedRestart,
} from './managed-restart-checkpoint.js';
import type { TRestartVerification } from './managed-restart-checkpoint.js';
import { retireRestartPosition, sealRestartPosition } from './managed-restart-ledger.js';
import type { ISessionJournalPort } from './execution-journal-store.js';
import type { IManagedTurnFence } from './managed-continuation.js';
import type { IManagedRestartCheckpoint } from './managed-restart-checkpoint.js';
import {
  buildPermissionEnforcer,
  buildConversationAgent,
  buildSessionTrackers,
} from './session-components.js';
import { buildCompactContext, compact, persistSession } from './session-history-ops.js';
import { createSessionId } from './session-id.js';
import {
  configureProvider,
  fireSessionEndHook,
  fireSessionStartHook,
} from './session-lifecycle.js';
import { requireHookTypeExecutors } from './require-hook-type-executors.js';
import { executeResume, type TSessionResumeOptions } from './session-resume.js';
import { sessionExecutionJournal, sessionRecoveryJournal } from './session-execution-journal.js';
import { executeRun } from './session-run.js';
import { notifyProviderCall } from './session-run-observation.js';
import { unresolvedExecutionMessage } from './execution-journal-store.js';
import {
  abandonedRoundResults,
  noteEffectAdmissions,
  pendingExecution,
  recoverableSessionExecution,
  unfinishedExecution,
} from './session-recoverable.js';
import type {
  IAbandonedExecutions,
  ISessionPendingExecution,
  ISessionRecoverableRunOptions,
  TSessionRecoverableResumeOptions,
  TSessionExecutionResult,
} from './session-recoverable.js';
import { SessionRuntimeTools, linkCancellation } from './session-runtime-tools.js';
import { SessionBusyError } from './turn-claim.js';
import type { IRuntimeToolInvokeOptions } from '@robota-sdk/agent-interface/session';

import type { CompactionOrchestrator } from './compaction-orchestrator.js';
import type { ContextWindowTracker } from './context-window-tracker.js';
import type { PermissionEnforcer } from './permission-enforcer.js';
import type {
  TPermissionHandler,
  TPermissionResult,
  IPermissionAskContext,
  TPermissionRequester,
  ITerminalOutput,
  ISpinner,
} from './permission-types.js';
import type { ISessionLogger, TSessionLogData } from './session-logger.js';
import type { IRunContext } from './session-run-context.js';
import type {
  ICompactEvent,
  ISessionOptions,
  ISessionShutdownOptions,
  ISessionRunOptions,
  TCompactTrigger,
} from './session-types.js';
import type {
  TExecutionProvider,
  IProviderRegistrationOptions,
  IExecutionJournal,
  IManagedTurnSettlement,
  IContextWindowState,
  TExecutionJournalRecord,
  IEventService,
  IToolSchema,
  IToolExecutionResult,
  IToolWithEventService,
  TToolParameters,
  TPermissionMode,
  IHookTypeExecutor,
  ISubprocessTraceEnv,
  ISideCallRequest,
  TSideCall,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { ConversationAgent } from '@robota-sdk/agent-core';
import type {
  IInteractiveSessionStore,
  ISystemPromptManifest,
} from '@robota-sdk/agent-interface/session';

export type {
  ICompactEvent,
  TPermissionHandler,
  TPermissionResult,
  IPermissionAskContext,
  TPermissionRequester,
  ITerminalOutput,
  ISpinner,
  ISessionOptions,
  ISessionShutdownOptions,
  TCompactTrigger,
};
export type { TAutoCompactThreshold } from './context-window-tracker.js';

function managedChanged(message: string): ExecutionRecoveryError {
  return new ExecutionRecoveryError('EXECUTION_RECOVERY_CONFLICT', message);
}

/** The port with its writer proof held to the synchronous rule every durable step relies on. */
function synchronousPort(port: ISessionJournalPort | undefined): ISessionJournalPort | undefined {
  return port === undefined
    ? undefined
    : {
        journal: port.journal,
        assertWriter: () => assertSynchronousCheckpoint(port.assertWriter()),
      };
}

const ABANDON_NOTE =
  'Abandoned by the user. Which tool calls had already run is unknown; effects may exist outside the session.';

/** Why a managed Session cannot exist, or run, without the journal port. */
const MANAGED_NEEDS_JOURNAL =
  "A managed provider runs the whole turn itself, so the journal is the only proof of what the turn did once the process is gone: pass `executionJournal` (the conversation's journal and its writer proof) with it.";

/** Wraps a ConversationAgent agent with project context, permission state, and optional persistence. */
export class Session extends SessionBase {
  protected readonly agent: ConversationAgent;
  /**
   * Session-owned observable event bus. Injected into the agent so tools (incl. the
   * `FunctionTool` span-completion emit) publish here; the interactive turn subscribes to it to
   * project per-operation spans onto session history. Exposed read-only via {@link getEventService}.
   */
  protected readonly eventService: IEventService = new ObservableEventService();
  protected readonly permissionEnforcer: PermissionEnforcer;
  protected readonly contextTracker: ContextWindowTracker;
  protected permissionMode: TPermissionMode;
  protected activePresetId: string;
  protected parallelSubagentsEnabled: boolean;
  protected readonly sessionId: string;
  protected aiProvider: TExecutionProvider;
  protected readonly toolSchemas: IToolSchema[];
  protected model: string;
  protected systemMessage: string;
  protected systemPromptManifest: ISystemPromptManifest | undefined;
  private readonly terminal: ITerminalOutput;
  private readonly sessionStore?: IInteractiveSessionStore;
  private readonly checkpointHistoryCallback?: () => void;
  private readonly hooks?: Record<string, unknown>;
  private readonly hookTypeExecutors: readonly IHookTypeExecutor[];
  private readonly canonicalizePath: (path: string) => string;
  private readonly onTextDeltaCallback?: (delta: string) => void;
  private readonly onThinkingDeltaCallback?: (delta: string) => void;
  private readonly onContextUpdateCallback?: (state: IContextWindowState) => void;
  private readonly onToolExecutionCallback?: ISessionOptions['onToolExecution'];
  private readonly onProviderCallCallback?: ISessionOptions['onProviderCall'];
  private readonly onCompactCallback?: (summary: string) => void;
  private readonly onCompactEventCallback?: ISessionOptions['onCompactEvent'];
  private readonly sessionLogger?: ISessionLogger;
  private readonly maxTurns?: number;
  protected readonly compactionOrchestrator: CompactionOrchestrator;
  private readonly runtimeTools: SessionRuntimeTools;
  private readonly wrapAddedTools: ISessionOptions['wrapAddedTools'];
  /** Tools added while a turn ran, applied when the next one starts. */
  private readonly pendingTools: IToolWithEventService[] = [];
  /** The last tool change; the next one waits for it. */
  private toolChange: Promise<void> = Promise.resolve();
  private shuttingDown = false;
  /** Set while a journaled execution's round is open in history; cleared once it settles or is abandoned. */
  private recoveryState:
    | { kind: 'ready' }
    | { kind: 'pending'; pending: ISessionPendingExecution; liveWaits: boolean }
    | {
        kind: 'save-required';
        pending?: ISessionPendingExecution;
        executionId?: string;
        liveWaits: boolean;
      } = { kind: 'ready' };
  private checkpointing = false;

  private get pendingExecution(): ISessionPendingExecution | undefined {
    return this.recoveryState.kind === 'ready' ? undefined : this.recoveryState.pending;
  }
  private setPending(pending: ISessionPendingExecution | undefined, liveWaits = false): void {
    if (this.recoveryState.kind === 'save-required') return;
    this.recoveryState = pending ? { kind: 'pending', pending, liveWaits } : { kind: 'ready' };
  }
  private shutdownPromise: Promise<void> | null = null;
  private readonly backgroundHooks: BackgroundHooks;
  private readonly commandSandbox: ISessionOptions['commandSandbox'];
  /** Stdout collected from SessionStart hooks, injected on first run(). */
  private sessionStartStdout = '';
  /** Absolute path to the session transcript file, if file-backed storage is active. */
  private readonly transcriptPath: string | undefined;

  constructor(options: ISessionOptions) {
    super(options.cwd, synchronousPort(options.executionJournal));
    const { tools, provider, systemMessage } = options;
    if (isManagedRunProvider(provider) && this.journalPort === undefined)
      throw new Error(MANAGED_NEEDS_JOURNAL);

    this.terminal = options.terminal;
    this.sessionStore = options.sessionStore;
    this.checkpointHistoryCallback = options.checkpointHistory;
    this.systemMessage = systemMessage;
    this.systemPromptManifest = options.systemPromptManifest;
    this.toolSchemas = tools.map((tool) => tool.schema);
    this.wrapAddedTools = options.wrapAddedTools;
    this.sessionLogger = options.sessionLogger;
    this.hooks = options.hooks;
    this.hookTypeExecutors = requireHookTypeExecutors(options.hookTypeExecutors, 'Session');
    this.backgroundHooks = options.backgroundHooks ?? new BackgroundHooks();
    this.commandSandbox = options.commandSandbox;
    this.canonicalizePath = options.canonicalizePath ?? ((path) => path);
    this.onTextDeltaCallback = options.onTextDelta;
    this.onThinkingDeltaCallback = options.onThinkingDelta;
    this.onContextUpdateCallback = options.onContextUpdate;
    this.onToolExecutionCallback = options.onToolExecution;
    this.onProviderCallCallback = options.onProviderCall;
    this.onCompactCallback = options.onCompact;
    this.onCompactEventCallback = options.onCompactEvent;
    this.maxTurns = options.maxTurns;
    if (typeof options.model !== 'string' || options.model.length === 0) {
      throw new Error('Session requires a model: pass `model`; the session has no default model.');
    }
    this.model = options.model;
    this.sessionId = options.sessionId ?? createSessionId();
    this.permissionMode =
      options.permissionMode ??
      (options.defaultTrustLevel ? TRUST_TO_MODE[options.defaultTrustLevel] : undefined) ??
      'default';
    this.activePresetId = options.activePresetId ?? 'default';
    // Default true preserves the current behavior — subagent dispatch is allowed
    // unless a preset explicitly disables it.
    this.parallelSubagentsEnabled = options.enableParallelSubagents ?? true;
    this.transcriptPath = options.transcriptPath;
    this.log('session_init', {
      cwd: this.cwd,
      systemPromptLength: systemMessage.length,
      systemPrompt: systemMessage,
      toolSchemas: this.toolSchemas,
      model: this.model,
      provider: provider.name,
    });
    this.aiProvider = provider;
    this.autoModeRefusal = options.autoModeRefusal;
    configureProvider(provider, options, (event, data) => this.log(event, data));
    this.permissionEnforcer = buildPermissionEnforcer(
      options,
      this.sessionId,
      this.cwd,
      () => this.permissionMode,
      this.transcriptPath,
      this.classifierSideCall,
      this.backgroundHooks.track,
    );
    this.requireClassifierFor(this.permissionMode);
    this.addPermissionModeGuard((next) => this.requireClassifierFor(next));
    const { contextTracker, compactionOrchestrator } = buildSessionTrackers(
      options,
      provider,
      this.model,
      () => resolveContextWindow(options.contextMaxTokens, this.aiProvider, this.model),
      this.sessionId,
      this.cwd,
      this.sideCallPort,
    );
    this.contextTracker = contextTracker;
    this.compactionOrchestrator = compactionOrchestrator;
    this.agent = buildConversationAgent(
      options,
      this.permissionEnforcer,
      tools,
      provider,
      this.model,
      systemMessage,
      this.eventService,
    );
    this.runtimeTools = new SessionRuntimeTools(
      this.agent,
      this.turnClaim,
      this.sessionId,
      options.ask,
    );
    this.backgroundHooks.track(
      fireSessionStartHook(
        this.sessionId,
        this.cwd,
        this.hooks,
        this.hookTypeExecutors,
        (stdout) => void (this.sessionStartStdout = stdout),
        this.permissionMode,
        this.transcriptPath,
      ),
    );
  }

  /**
   * @param options.ephemeralSystemContext a transient system-role block included in this
   *   turn's model call only, never persisted to history (thin pass-through to agent-core `IRunOptions`).
   * REJECTS with `SessionBusyError` if a turn is in flight; see `turn-claim.ts`.
   *
   * A managed provider runs the whole turn itself, so the Session journals it: it refuses behind an
   * execution its journal shows unfinished, seals each execution of the turn once the conversation
   * settled it, and refuses a turn that parks.
   */
  async run(message: string, rawInput?: string, options?: ISessionRunOptions): Promise<string> {
    if (isManagedRunProvider(this.aiProvider)) return this.runManaged(message, rawInput, options);
    return this.runTurn(message, rawInput, options, false);
  }

  /**
   * Run with durable approval requests instead of a live approval Promise. A managed provider
   * journals through the Session's own port, never a per-turn journal: it runs through `run`.
   */
  runRecoverable(
    message: string,
    options: ISessionRecoverableRunOptions,
    rawInput?: string,
  ): Promise<TSessionExecutionResult> {
    if (isManagedRunProvider(this.aiProvider))
      return Promise.reject(
        new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_REQUIRED',
          "A managed provider journals through the Session's own journal port: run the turn with run(), not a per-turn journal.",
        ),
      );
    return recoverableSessionExecution(
      () => this.runTurn(message, rawInput, options, true),
      options.executionJournal,
    );
  }

  /** One managed turn through the Session's durable journal. */
  private async runManaged(
    message: string,
    rawInput: string | undefined,
    options: ISessionRunOptions | undefined,
  ): Promise<string> {
    const port = this.journalPort;
    if (port === undefined)
      throw new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', MANAGED_NEEDS_JOURNAL);
    if (options?.executionJournal !== undefined)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        "A managed turn journals through the Session's own journal port; pass no per-turn executionJournal.",
      );
    if (this.turnClaim.isRunning())
      throw new SessionBusyError('A turn is already running on this Session');
    const { journal } = port;
    const unresolved = await journal.unresolved();
    if (unresolved.length > 0)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        unresolvedExecutionMessage(unresolved),
      );
    const executions = new Set<string>();
    const tracked = {
      read: (executionId: string) => journal.read(executionId),
      append: (record: TExecutionJournalRecord) => {
        executions.add(record.executionId);
        return journal.append(record);
      },
    };
    let response: string;
    try {
      response = await this.runTurn(
        message,
        rawInput,
        { ...options, executionJournal: tracked },
        true,
        async (checkpoint) => {
          const { executionId } = checkpoint;
          // Once the seal is acknowledged the execution is no longer this turn's to seal.
          await sealRestartPosition(port, executionId, checkpoint, () =>
            executions.delete(executionId),
          );
        },
      );
    } catch (error) {
      if (error instanceof ExecutionSuspendedError)
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_REQUIRED',
          'The managed turn is waiting for an approval this host cannot answer. Abandon the execution to continue.',
        );
      if (this.pendingExecution === undefined) {
        for (const executionId of executions) {
          try {
            await journal.seal(executionId, { reason: 'failed' });
          } catch {
            // allow-fallback: the turn's own error is the one to report; an execution left unsealed
            // blocks the next turn, which is the fail-closed answer to a journal that cannot be sealed.
          }
        }
      }
      throw error;
    }
    for (const executionId of executions) await journal.seal(executionId, { reason: 'completed' });
    return response;
  }

  private async runTurn(
    message: string,
    rawInput: string | undefined,
    value: ISessionRunOptions | undefined,
    checkpointedApprovals: boolean,
    seal?: (checkpoint: IManagedRestartCheckpoint) => Promise<void>,
  ): Promise<string> {
    const options = value ? { ...value } : undefined;
    if (this.shuttingDown) throw new Error('[LIFECYCLE] Session is shutting down');
    const managedProvider = isManagedRunProvider(this.aiProvider) ? this.aiProvider : undefined;
    const managed = managedProvider !== undefined;
    const continuesLive =
      managedProvider !== undefined && managedProvider.continuation.mode !== 'fresh';
    const journal = options?.executionJournal;
    const readable = journal && 'read' in journal && typeof journal.read === 'function';
    this.assertProviderRunnable(!!(managed && checkpointedApprovals && readable));
    this.assertInputAllowed();
    const controller = this.turnClaim.claim(); // Synchronously, before any await.
    const unlink = linkCancellation(controller, options?.signal);
    const { signal } = controller;
    // What a managed turn settled, kept outside the try so a clean cancel can still record it.
    let fence: IManagedTurnFence | undefined;
    // Written by the admission's `settle`, so no assignment narrows it here.
    let settlement = undefined as IManagedTurnSettlement | undefined;
    let commitManagedTurn: (() => Promise<void>) | undefined;
    let releaseToolProjection: (() => void) | undefined;
    // Whether the reply to a peer exists is decided per turn.
    this.permissionEnforcer.beginTurn(options?.peerTurn === true, checkpointedApprovals, managed);
    try {
      signal.throwIfAborted();
      const restartHost = this.journalPort;
      // A model-step turn may change a prefix a saved native position names, so the position goes first.
      if (!managed && restartHost !== undefined) retireRestartPosition(restartHost);
      const checkpointNativeRestart =
        restartHost !== undefined &&
        typeof seal === 'function' &&
        managedProvider?.continuation.mode === 'restartable';
      // Tools added while the last turn ran join at this boundary, before any request of this turn;
      // a change already in flight finishes first, so the turn never sees a list mid-update.
      await this.serializeToolChange(async () => {
        if (checkpointNativeRestart && this.managedContinuation.hasRestoredPrefix())
          await this.agent.ensureReady();
        await this.applyPendingTools();
        if (continuesLive) releaseToolProjection = this.managedContinuation.claimToolProjection();
      });
      let restartLoad: TRestartVerification | undefined;
      if (managedProvider) {
        const tools = this.agent.getOfferedToolSchemas();
        // A position verified by an earlier turn that never reached the native process is held.
        if (
          checkpointNativeRestart &&
          this.managedContinuation.hasRestoredPrefix() &&
          !this.managedContinuation.hasHeldRestart()
        )
          restartLoad = await verifyManagedRestart({
            port: restartHost,
            snapshot: this.getConversationSnapshot(),
            provider: managedProvider,
            model: this.model,
            tools,
          });
        signal.throwIfAborted();
        fence = this.managedContinuation.admit({
          sessionId: this.sessionId,
          provider: managedProvider,
          model: this.model,
          history: this.agent.getHistory(),
          tools,
          hasStore: !!(this.checkpointHistoryCallback || this.sessionStore),
          restart: restartLoad,
        });
      }
      const hostJournal = options?.executionJournal
        ? sessionExecutionJournal(options.executionJournal, {
            sessionId: this.sessionId,
            cwd: this.cwd,
            peerTurn: options.peerTurn === true,
            canonicalizePath: this.canonicalizePath,
          })
        : undefined;
      const runOptions = hostJournal ? { ...options, executionJournal: hostJournal } : options;
      if (managedProvider && continuesLive && fence) {
        const admitted = fence;
        commitManagedTurn = async () => {
          const history = this.agent.getHistory();
          const tools = this.agent.getOfferedToolSchemas();
          // A turn the provider never attested leaves its continuation ended.
          if (settlement === undefined) return;
          const settled = settlement;
          const binding = this.managedContinuation.commit(admitted, settled, {
            provider: managedProvider,
            model: this.model,
            history,
            tools,
          });
          const { continuation } = managedProvider;
          if (
            binding &&
            continuation.mode === 'restartable' &&
            typeof seal === 'function' &&
            restartHost &&
            hostJournal?.read
          ) {
            try {
              restartHost.assertWriter();
              const checkpoint = await createManagedRestartCheckpoint({
                snapshot: this.getConversationSnapshot(),
                provider: managedProvider,
                model: this.model,
                binding,
                tools,
                readJournal: hostJournal.read.bind(hostJournal),
                settledActions: settled.actionIds,
                frameIds: settled.frameIds,
              });
              if (checkpoint && this.managedContinuation.isCurrent(binding)) {
                restartHost.assertWriter();
                await seal(checkpoint);
                // Only a position the host acknowledged as saved is the provider's to rely on.
                continuation.sealed(structuredClone(binding));
              }
            } catch (error) {
              // A saved turn can continue live when its restart position cannot be attested.
              this.logRestartAttestationFailure(error);
            }
          }
        };
      }
      const response = await executeRun(
        message,
        rawInput,
        this.buildRunContext(options?.executionJournal !== undefined),
        signal,
        runOptions,
        managed
          ? {
              binding: fence!.binding,
              ...(fence!.restartPosition === undefined ? {} : { restart: fence!.restartPosition }),
              check: (messages) => {
                if (checkpointNativeRestart) restartHost.assertWriter();
                // A conversation with nothing committed has no fence to match yet.
                if (messages.length === 0 && fence!.history.length === 0) return;
                if (!isUniversalValueEqual(messages, fence!.history))
                  throw managedChanged(
                    'Managed native continuation history changed before admission',
                  );
                if (!isUniversalValueEqual(this.agent.getOfferedToolSchemas(), fence!.tools))
                  throw managedChanged(
                    'Managed native continuation tools changed before admission',
                  );
                if (this.model !== fence!.model)
                  throw managedChanged(
                    'Managed native continuation model changed before admission',
                  );
              },
              assertActive: () => {
                if (!this.turnClaim.holds(controller))
                  throw new ExecutionRecoveryError(
                    'EXECUTION_RECOVERY_CONFLICT',
                    'Managed turn no longer owns the Session',
                  );
                signal.throwIfAborted();
              },
              // The one step before the user message commits: nothing refused earlier changed
              // anything, and the saved position goes with the prefix it names.
              begin: () => {
                signal.throwIfAborted();
                if (checkpointNativeRestart) restartHost.assertWriter();
                this.managedContinuation.begin(fence!);
              },
              settle: (settled) => {
                settlement = settled;
              },
            }
          : undefined,
      );
      this.setPending(undefined);
      this.commitConversation();
      await commitManagedTurn?.();
      return response;
    } catch (error) {
      // The connection ended before any input reached it: the saved prefix is what a restart attaches to.
      if (error instanceof ManagedTurnRefusedError && error.reason === 'connection-ended')
        this.managedContinuation.endConnection();
      if (error instanceof ExecutionSuspendedError) {
        this.setPending(pendingExecution(error), true);
        signal.throwIfAborted();
      } else if (options?.executionJournal) {
        this.setPending(unfinishedExecution(this.agent.getHistory(), undefined, new Set()));
      }
      const saved = this.saveAfterFailure(error);
      if (
        saved &&
        this.pendingExecution === undefined &&
        // A rejection the provider attested keeps the connection, as does a cancel it stopped
        // cleanly; a thrown failure ends it, whatever wrapped the error on its way here.
        ((settlement?.outcome === 'rejected' && !signal.aborted) ||
          (settlement?.outcome === 'interrupted' && signal.aborted))
      )
        await commitManagedTurn?.();
      throw error;
    } finally {
      // A turn that began and was never attested leaves its connection to nobody but the provider.
      this.managedContinuation.endUnattested();
      releaseToolProjection?.();
      this.permissionEnforcer.endTurn();
      unlink();
      this.turnClaim.release(controller);
    }
  }

  /** Resume the original Session execution under current permissions without submitting input. */
  async resume(options: TSessionResumeOptions): Promise<string> {
    return this.resumeTurn(options, false);
  }

  /** Recheck current permissions and continue exact journaled responses without another input. */
  resumeRecoverable(options: TSessionRecoverableResumeOptions): Promise<TSessionExecutionResult> {
    return recoverableSessionExecution(() => this.resumeTurn(options, true), options.journal);
  }

  private async resumeTurn(
    value: TSessionRecoverableResumeOptions,
    checkpointedApprovals: boolean,
  ): Promise<string> {
    const options = { ...value, toolResponses: structuredClone(value.toolResponses) };
    if (this.shuttingDown) throw new Error('[LIFECYCLE] Session is shutting down');
    this.assertProviderRunnable();
    this.assertCheckpointSettled();
    if (this.pendingExecution && this.pendingExecution.executionId !== options.executionId)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'A different Session execution is pending',
      );
    const controller = this.turnClaim.claim();
    const unlink = linkCancellation(controller, options.signal);
    const admitted = new Set<string>();
    try {
      controller.signal.throwIfAborted();
      await this.serializeToolChange(() => this.applyPendingTools());
      const journal = sessionRecoveryJournal(
        noteEffectAdmissions(options.journal, admitted, () => {
          if (this.recoveryState.kind === 'pending') this.recoveryState.liveWaits = false;
        }),
        this.sessionId,
        this.cwd,
        (peerTurn) => this.permissionEnforcer.beginTurn(peerTurn, checkpointedApprovals),
        this.canonicalizePath,
      );
      const response = await executeResume(this.buildRunContext(true), {
        ...options,
        journal,
        signal: controller.signal,
      });
      this.setPending(undefined);
      this.commitConversation(options.executionId);
      return response;
    } catch (error) {
      if (error instanceof ExecutionSuspendedError) {
        this.setPending(pendingExecution(error), true);
        controller.signal.throwIfAborted();
      } else {
        // Settled rounds end the execution like an ordinary turn; a round left open keeps it pending.
        this.setPending(
          unfinishedExecution(this.agent.getHistory(), this.pendingExecution, admitted),
        );
      }
      this.saveAfterFailure(error);
      throw error;
    } finally {
      this.permissionEnforcer.endTurn();
      unlink();
      this.turnClaim.release(controller);
    }
  }

  /** The execution blocking new input, if any: parked on saved waits, or left open by a failure. */
  getPendingExecution(): ISessionPendingExecution | undefined {
    return structuredClone(this.pendingExecution);
  }

  /**
   * Give up a pending execution so the Session accepts new input. Nothing runs and nothing is
   * journaled: calls its parked round left open are closed in history as failed, and the journal's
   * records stay with the host. Resuming the execution afterwards is refused as a history conflict.
   */
  abandonPendingExecution(executionId: string): void {
    if (this.shuttingDown) throw new Error('[LIFECYCLE] Session is shutting down');
    if (this.recoveryState.kind === 'save-required') {
      if (this.recoveryState.executionId !== executionId || this.pendingExecution)
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_CONFLICT',
          'Checkpoint the unresolved Session transition first',
        );
      this.checkpoint();
      return;
    }
    const pending = this.pendingExecution;
    if (!pending) return;
    if (pending.executionId !== executionId)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'A different Session execution is pending',
      );
    const controller = this.turnClaim.claim();
    try {
      const liveWaits = this.recoveryState.kind === 'pending' && this.recoveryState.liveWaits;
      for (const message of abandonedRoundResults(this.agent.getHistory(), pending, liveWaits))
        this.agent.injectRawMessage(message);
      this.setPending(undefined);
      this.commitConversation(executionId);
    } finally {
      this.turnClaim.release(controller);
    }
  }

  /**
   * Executions the Session's durable journal holds open that it cannot see in its own history,
   * because the process that ran them ended mid-turn. Memory only: the journal is the authority,
   * read again by `refreshUnresolvedExecutions`, so nothing here is saved.
   */
  private unresolvedExecutions: readonly string[] = [];

  /**
   * Read the journal again and refuse new input while an execution stands open in it: its effects
   * are unproven, so nothing queues behind it. A host calls this when it starts the session.
   */
  async refreshUnresolvedExecutions(): Promise<readonly string[]> {
    const port = this.journalPort;
    if (port === undefined || this.turnClaim.isRunning()) return this.unresolvedExecutions;
    this.unresolvedExecutions = [...(await port.journal.unresolved())];
    return this.unresolvedExecutions;
  }

  /**
   * Give up every unfinished managed execution so the Session accepts input again. Each is sealed
   * `abandoned` first, so it can never be resumed whatever happens next, and the Session then
   * closes the calls its open round left unanswered. Nothing runs and nothing is replayed; the
   * person is told the outcome of those calls is unknown. Refused while a turn runs.
   */
  async abandonUnresolvedExecutions(): Promise<IAbandonedExecutions> {
    if (this.turnClaim.isRunning())
      throw new SessionBusyError('Cannot abandon an execution while a turn is running');
    const port = this.journalPort;
    if (port === undefined)
      return {
        executionIds: [],
        message: 'This session keeps no execution journal, so no managed execution can be pending.',
      };
    const pending = this.pendingExecution;
    const executionIds = new Set(await port.journal.unresolved());
    if (pending) executionIds.add(pending.executionId);
    if (executionIds.size === 0) {
      // A hold placed at start can outlive its executions (another process sealed them since).
      this.unresolvedExecutions = [];
      return { executionIds: [], message: 'No managed execution is waiting to be abandoned.' };
    }
    // The saved position goes before anything is sealed, and the connection ends with it.
    this.managedContinuation.invalidate('turn-unattested');
    for (const executionId of executionIds)
      await port.journal.seal(executionId, { reason: 'abandoned', note: ABANDON_NOTE });
    if (pending) this.abandonPendingExecution(pending.executionId);
    this.unresolvedExecutions = [];
    const ids = [...executionIds];
    return {
      executionIds: ids,
      message:
        `Abandoned ${ids.length === 1 ? 'managed execution' : 'managed executions'} ${ids.join(', ')}. ` +
        'It will not be resumed or re-run. Tool calls it had already started may have changed files or ' +
        'reached outside this session; check before repeating the work.',
    };
  }

  /** Refuse admission before callers resolve input or change scheduling state. */
  assertInputAllowed(): void {
    if (this.shuttingDown) throw new Error('[LIFECYCLE] Session is shutting down');
    this.assertCheckpointSettled();
    if (this.pendingExecution)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        'Resume or abandon the pending Session execution before submitting new input',
      );
    if (this.unresolvedExecutions.length > 0)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        unresolvedExecutionMessage(this.unresolvedExecutions),
      );
  }
  /** A provider that cannot answer model requests runs a turn only through its recoverable, journaled path. */
  private assertProviderRunnable(allowManaged = false): void {
    if (!allowManaged)
      requireCapability(
        this.aiProvider,
        'modelRequests',
        'run a turn without a recoverable journal',
      );
  }
  private assertCheckpointSettled(): void {
    if (this.checkpointing || this.recoveryState.kind === 'save-required')
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        'Call Session.checkpoint() to save the unresolved conversation transition',
      );
  }
  getConversationSnapshot(): ISessionConversationSnapshot {
    return structuredClone({
      id: this.sessionId,
      cwd: this.canonicalizePath(this.cwd),
      messages: this.agent.getHistory(),
      ...(this.pendingExecution ? { pendingExecution: this.pendingExecution } : {}),
    });
  }
  /** Install a complete same-owner snapshot on a pristine, idle Session. */
  restoreConversation(snapshot: ISessionConversationSnapshot): void {
    this.assertInputAllowed();
    if (
      this.turnClaim.isRunning() ||
      this.agent.getHistory().some((message) => message.role !== 'system')
    )
      throw new Error('Conversation restore requires a pristine idle Session');
    if (
      snapshot.id !== this.sessionId ||
      this.canonicalizePath(snapshot.cwd) !== this.canonicalizePath(this.cwd)
    )
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'Conversation owner or workspace differs',
      );
    const decoded = decodeInteractiveSessionRecord({
      id: snapshot.id,
      cwd: snapshot.cwd,
      messages: snapshot.messages,
      ...(snapshot.pendingExecution === undefined
        ? {}
        : { pendingExecution: snapshot.pendingExecution }),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    if (decoded.status !== 'valid')
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_INVALID',
        'Invalid conversation recovery snapshot',
      );
    const conversation = structuredClone(decoded.record);
    this.agent.clearHistory();
    this.managedContinuation.reset();
    for (const message of conversation.messages) this.agent.injectRawMessage(message);
    this.setPending(conversation.pendingExecution);
    this.syncContextFromHistory();
    this.managedContinuation.markRestored();
  }
  /** Retry only persistence, never model or tool execution. A sink must acknowledge synchronously. */
  checkpoint(): void {
    if (this.turnClaim.isRunning() || this.checkpointing)
      throw new Error('Cannot checkpoint during a Session transition');
    if (!this.checkpointHistoryCallback && !this.sessionStore)
      throw new Error('Session checkpoint requires a persistence sink');
    this.commitConversation(
      this.recoveryState.kind === 'save-required' ? this.recoveryState.executionId : undefined,
    );
  }
  private commitConversation(executionId?: string): void {
    if (!this.checkpointHistoryCallback && !this.sessionStore) return;
    if (this.checkpointing) throw new Error('Reentrant Session checkpoint');
    const pending = this.pendingExecution;
    const liveWaits = this.recoveryState.kind !== 'ready' && this.recoveryState.liveWaits;
    this.checkpointing = true;
    try {
      if (this.checkpointHistoryCallback)
        assertSynchronousCheckpoint(this.checkpointHistoryCallback());
      else this.persistSessionInternal(true);
      this.recoveryState = pending ? { kind: 'pending', pending, liveWaits } : { kind: 'ready' };
    } catch (error) {
      this.recoveryState = {
        kind: 'save-required',
        pending,
        liveWaits,
        executionId: executionId ?? pending?.executionId,
      };
      throw error;
    } finally {
      this.checkpointing = false;
    }
  }
  /** Whether the conversation was saved; a failure to save never replaces the original error. */
  private saveAfterFailure(error: unknown): boolean {
    if (this.recoveryState.kind === 'save-required') return false;
    try {
      this.commitConversation();
      return true;
    } catch (saveError) {
      if (error instanceof ExecutionSuspendedError) throw saveError;
      try {
        this.log('error', {
          message: `Session checkpoint failed while preserving the execution error: ${saveError instanceof Error ? saveError.message : String(saveError)}`,
          stack: saveError instanceof Error ? (saveError.stack ?? '') : '',
          historyLength: this.agent.getHistory().length,
        });
      } catch {
        // allow-fallback: a secondary diagnostic must never replace the original execution failure.
      }
      return false;
    }
  }

  /**
   * Make tools available from the next turn on — for a capability that became usable mid-session,
   * such as an MCP server connected after its sign-in. Each goes through the same wrappers and
   * permission gate as a tool present from the start. A tool whose name the session already has, or
   * has queued, is left out rather than replacing the one the conversation has been using.
   *
   * The tool list is part of what a provider caches a prompt by, and a turn's rounds must all see
   * the same list: while a turn runs, the tools wait and are applied when the next turn starts;
   * otherwise they are applied now. Calls are serialized, so two concurrent ones both land.
   * Resolves to the names that will be offered.
   */
  addTools(tools: readonly IToolWithEventService[]): Promise<readonly string[]> {
    this.assertInputAllowed();
    if (this.shuttingDown) {
      return Promise.reject(new Error('[LIFECYCLE] Session is shutting down'));
    }
    return this.serializeToolChange(async () => {
      const known = new Set([
        ...this.toolSchemas.map((schema) => schema.name),
        ...this.pendingTools.map((tool) => tool.schema.name),
      ]);
      const fresh: IToolWithEventService[] = [];
      for (const tool of tools) {
        if (known.has(tool.schema.name)) continue;
        known.add(tool.schema.name);
        fresh.push(tool);
      }
      if (fresh.length === 0) {
        if (!this.turnClaim.isRunning()) await this.applyPendingTools();
        return [];
      }
      this.managedContinuation.assertToolChangeAllowed();
      this.pendingTools.push(...fresh);
      if (!this.turnClaim.isRunning()) await this.applyPendingTools();
      return fresh.map((tool) => tool.schema.name);
    });
  }

  /** Runs `change` after every tool change before it, so each reads the list the last one wrote. */
  private serializeToolChange<T>(change: () => Promise<T>): Promise<T> {
    const result = this.toolChange.then(change);
    this.toolChange = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Registers the queued tools with the agent. Only ever called inside `serializeToolChange`. */
  private async applyPendingTools(): Promise<void> {
    if (this.pendingTools.length === 0) return;
    const fresh = [...this.pendingTools];
    await this.agent.ensureReady();
    const wrapped = this.permissionEnforcer.wrapTools(this.wrapAddedTools?.(fresh) ?? fresh);
    await this.agent.updateTools([...(this.agent.getExecutionConfig().tools ?? []), ...wrapped]);
    this.pendingTools.splice(0, fresh.length);
    this.toolSchemas.push(...wrapped.map((tool) => tool.schema));
  }

  async listRuntimeTools(): Promise<IToolSchema[]> {
    if (this.shuttingDown) throw new Error('[LIFECYCLE] Session is shutting down');
    return this.agent.listRuntimeTools();
  }

  async invokeRuntimeTool(
    name: string,
    parameters: TToolParameters,
    options?: IRuntimeToolInvokeOptions,
  ): Promise<IToolExecutionResult> {
    if (this.shuttingDown) throw new Error('[LIFECYCLE] Session is shutting down');
    this.assertInputAllowed();
    return this.runtimeTools.invoke(name, parameters, options);
  }

  /**
   * The session-owned observable event bus the agent's tools publish to. The interactive
   * turn subscribes to it to collect span-completion events and project them onto session history.
   */
  getEventService(): IEventService {
    return this.eventService;
  }

  private log(event: string, data: TSessionLogData): void {
    this.sessionLogger?.log(this.sessionId, event, data);
  }

  /** The turn is already committed, so a restart position that could not be saved is only reported. */
  private logRestartAttestationFailure(error: unknown): void {
    try {
      this.log('error', {
        message: `Managed restart position could not be saved: ${error instanceof Error ? error.message : String(error)}`,
        stack: error instanceof Error ? (error.stack ?? '') : '',
        historyLength: this.agent.getHistory().length,
      });
    } catch {
      // allow-fallback: a diagnostic failure must never undo a committed turn.
    }
  }

  private persistSessionInternal(strict = false): void {
    if (!this.sessionStore) return;
    const outcome = persistSession({
      sessionId: this.sessionId,
      cwd: this.cwd,
      systemPrompt: this.systemMessage,
      systemPromptManifest: this.systemPromptManifest,
      toolSchemas: this.toolSchemas,
      sessionStore: this.sessionStore,
      conversation: this.getConversationSnapshot(),
      getFullHistory: () => this.getFullHistory(),
    });
    if (strict && outcome.status !== 'valid') {
      throw new Error(`Session history could not be durably checkpointed: ${outcome.status}`);
    }
  }

  /**
   * Resolves once every hook fired for this session without being awaited has settled, one fired
   * during the wait included. Never rejects: such a hook is informational, and its failure is only logged.
   * A hook's own executor must not await it, nor `shutdown()`: it would wait for itself.
   */
  whenBackgroundHooksSettled(): Promise<void> {
    return this.backgroundHooks.whenSettled();
  }

  /**
   * Gracefully end the session and fire SessionEnd hooks once — **best-effort** (disposal
   * convention): never rejects, so `void session.shutdown()` cannot become an
   * unhandled rejection. Step failures are recorded to the session log and remaining steps
   * still run. SessionEnd does not wait for the hooks fired without being awaited; this promise
   * does, so no hook of the session runs once it has resolved. The session sets hooks no time limit
   * of its own.
   */
  shutdown(options: ISessionShutdownOptions = {}): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    const reason = options.reason ?? 'other';
    const step = async (label: string, run: () => Promise<void> | void): Promise<void> => {
      try {
        await run();
      } catch (error) {
        // allow-fallback: best-effort disposal IS the contract — the failure is logged and remaining shutdown steps still run (disposal convention)
        this.log('session_shutdown_step_error', {
          step: label,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    this.shutdownPromise = (async () => {
      await step('abort', () => this.abort());
      await step('drain-direct-tool', () => this.runtimeTools.drain());
      await step('drain-turn', () => this.turnClaim.drained);
      await step('release-command-sandbox', () => this.commandSandbox?.releaseSession?.(this.sessionId));
      await step('release-managed-connection', () => this.managedContinuation.release());
      this.log('session_shutdown', { reason });
      await step('persist', () => this.persistSessionInternal());
      await step('session-end-hook', () =>
        fireSessionEndHook(
          this.sessionId,
          this.cwd,
          reason,
          this.hooks,
          this.hookTypeExecutors,
          this.permissionMode,
          this.transcriptPath,
        ),
      );
      // After SessionEnd, so a host that gives up on a slow hook and exits has not lost SessionEnd.
      await step('background-hooks', () => this.whenBackgroundHooksSettled());
      // (SPEC § Disposal Chain Contract): shutdown drives agent destruction —
      // plugins are disposed so no timers/listeners survive and the process can exit.
      await step('destroy-agent', async () => {
        await this.agent.destroy();
      });
    })();
    return this.shutdownPromise;
  }

  /**
   * End live managed continuation after the one change the Session cannot observe itself: a code
   * rewind that restores edit checkpoints without touching history. The saved position is retired
   * under the writer proof, the connection is released, and the next managed turn on an existing
   * conversation is refused with the reason until the conversation starts over.
   */
  endManagedContinuation(ended: 'workspace-rewound'): void {
    this.managedContinuation.invalidate(ended);
  }

  swapProvider(
    newProvider: TExecutionProvider,
    model: string,
    options?: IProviderRegistrationOptions,
  ): void {
    this.assertInputAllowed();
    if (this.turnClaim.isRunning()) {
      throw new SessionBusyError('Cannot change the provider while a session operation is active');
    }
    // Both ends must allow it: the provider in place cannot be replaced, and a provider that cannot
    // be reconfigured cannot be put in place of one that can. The conversation continues unchanged.
    requireCapability(this.aiProvider, 'reconfiguration', 'changing the provider');
    requireCapability(newProvider, 'reconfiguration', 'changing the provider');
    this.agent.swapDefaultProvider(newProvider, model, options);
    if ('onServerToolUse' in newProvider) {
      (
        newProvider as { onServerToolUse?: (name: string, input: Record<string, string>) => void }
      ).onServerToolUse = (name: string, input: Record<string, string>) =>
        this.log('server_tool', { tool: name, ...input });
    }
    this.aiProvider = newProvider;
    this.setActiveModel(model);
  }

  /**
   * A provider request beside a run, made for `purpose` (a title, advice, a verdict, a summary).
   * It crosses the same call path as a round and is observed once, sourced `{ kind: 'side',
   * purpose }`, through `onProviderCall`. `request.provider` names the provider that answers; absent,
   * the session's own. A managed provider is refused. The next run waits for it to settle.
   */
  sideCall(
    purpose: string,
    request: Omit<ISideCallRequest, 'onExecutionEvent'>,
  ): Promise<TUniversalMessage> {
    return this.agent.sideCall(purpose, {
      ...request,
      onExecutionEvent: (event, data) => {
        if (event === PROVIDER_CALL_EVENTS.COMPLETED)
          notifyProviderCall(this.onProviderCallCallback, data);
      },
    });
  }

  /** The port the session hands to what makes requests beside a run. */
  private readonly sideCallPort: TSideCall = (purpose, request) => this.sideCall(purpose, request);

  /**
   * The port the auto-mode classifier judges through. A classifier that names its own provider (a
   * composer's helper) is answered by it; otherwise the session's current provider answers, where
   * the request names the session's current model: the one the classifier fixed at creation may
   * belong to a provider the session has since left.
   */
  private readonly classifierSideCall: TSideCall = (purpose, request) =>
    this.sideCall(purpose, {
      ...request,
      provider: request.provider ?? this.aiProvider,
      ...(request.provider === undefined && {
        options: { ...request.options, model: this.model },
      }),
    });

  async compact(
    instructions?: string,
    trigger: TCompactTrigger = 'manual',
    signal?: AbortSignal,
    executionJournal?: IExecutionJournal,
  ): Promise<void> {
    this.assertInputAllowed();
    const controller = this.turnClaim.claim();
    const unlink = linkCancellation(controller, signal);
    try {
      await this.compactWith(instructions, trigger, controller.signal, undefined, executionJournal);
    } finally {
      unlink();
      this.turnClaim.release(controller);
    }
  }

  /** `hookTraceEnv` reaches PreCompact only for a compaction inside a prompt (see `executeRun`). */
  private async compactWith(
    instructions: string | undefined,
    trigger: TCompactTrigger,
    signal?: AbortSignal,
    hookTraceEnv?: ISubprocessTraceEnv,
    executionJournal?: IExecutionJournal,
  ): Promise<void> {
    const extras = {
      systemMessage: this.systemMessage,
      compactionOrchestrator: this.compactionOrchestrator,
      onCompactCallback: this.onCompactCallback,
      onCompactEventCallback: this.onCompactEventCallback,
      trigger,
      ...(hookTraceEnv ? { hookTraceEnv } : {}),
      ...(executionJournal ? { executionJournal } : {}),
    };
    await compact(instructions, buildCompactContext(this.buildRunContext(), extras), signal);
  }

  private buildRunContext(journaled = false): IRunContext {
    return {
      sessionId: this.sessionId,
      cwd: this.cwd,
      model: this.model,
      effort: this.getModelEffort(),
      agent: this.agent,
      aiProvider: this.aiProvider,
      contextTracker: this.contextTracker,
      hooks: this.hooks,
      hookTypeExecutors: this.hookTypeExecutors,
      trackBackground: this.backgroundHooks.track,
      sessionStartStdout: this.sessionStartStdout,
      log: (event: string, data: TSessionLogData) => this.log(event, data),
      compact: (signal, hookTraceEnv, executionJournal) =>
        this.compactWith(undefined, 'auto', signal, hookTraceEnv, executionJournal),
      persistSession: () => this.persistSessionInternal(),
      checkpointHistory:
        this.checkpointHistoryCallback || this.sessionStore
          ? () => {
              if (journaled)
                this.setPending(
                  unfinishedExecution(this.agent.getHistory(), this.pendingExecution, new Set()),
                );
              this.commitConversation();
            }
          : undefined,

      getSessionStore: () => !!this.sessionStore,
      clearSessionStartStdout: () => void (this.sessionStartStdout = ''),
      permissionMode: this.permissionMode,
      transcriptPath: this.transcriptPath,
      maxTurns: this.maxTurns,
      onTextDelta: this.onTextDeltaCallback,
      onThinkingDelta: this.onThinkingDeltaCallback,
      onContextUpdate: this.onContextUpdateCallback,
      onToolExecution: this.onToolExecutionCallback,
      ...(this.onProviderCallCallback ? { onProviderCall: this.onProviderCallCallback } : {}),
      emitProviderFallback: (notice) =>
        this.eventService.emit(
          PROVIDER_FALLBACK_EVENTS.SWITCHED,
          {
            timestamp: new Date(),
            fromProvider: notice.from.provider,
            fromModel: notice.from.model,
            toProvider: notice.to.provider,
            toModel: notice.to.model,
            reason: notice.reason,
          },
          {
            ownerType: 'session',
            ownerId: this.sessionId,
            ownerPath: [{ type: 'session', id: this.sessionId }],
          },
        ),
      knownToolNames: this.toolSchemas.map((tool) => tool.name),
    };
  }
}
