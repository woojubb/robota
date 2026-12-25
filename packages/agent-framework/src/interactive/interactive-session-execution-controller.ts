import type { IToolAppView, TUniversalMessagePart } from '@robota-sdk/agent-core';
/** InteractiveSession execution lifecycle, queue, streaming, and tool state. */

import {
  createUserMessage,
  createSystemMessage,
  isMintedSpanId,
  messageToHistoryEntry,
  randomHex,
  randomId,
  spanIdFromMintedId,
} from '@robota-sdk/agent-core';

import { InteractiveExecutionClaimOwner } from './interactive-execution-claim.js';
import { checkAndRefreshContextIfStale } from './interactive-session-context-refresh.js';
import {
  LiveToolCallOwnership,
  createLivePromptContentAccumulator,
  enqueueLivePromptContent,
} from './interactive-session-live-prompt-content.js';
import {
  LivePromptTraceAccumulator,
  enqueueLivePromptTrace,
  reportLivePromptTraceProjectionFailure,
  reportTraceContextUnavailable,
} from './interactive-session-live-prompt-trace.js';
import {
  projectCompactEvent,
  projectForkSkillEnding,
  projectToolExecution,
} from './interactive-session-execution-events.js';
import { PendingInputQueue } from './interactive-session-pending-queue.js';
import { capturePostTurnMemory } from './interactive-session-post-turn-memory.js';
import { executePromptTurn, promptTurnAttribution } from './interactive-session-prompt.js';
import { toProviderCallTraceEntry } from './provider-call-record.js';
import { ToolAppViewStore, pickToolAppView } from './interactive-session-app-views.js';
import { STREAMING_FLUSH_INTERVAL_MS } from './interactive-session-streaming.js';
import {
  attributeTurnModels,
  recordUsageObservation,
} from './interactive-session-usage-observation.js';
import { TurnSettlerRegistry } from './turn-settler-registry.js';
import { humanizeApiError } from '../utils/error-humanizer.js';
import { advisorToolLineLabel } from '../advisor/advisor-tool.js';

import type { IExecutionClaim } from './interactive-execution-claim.js';
import type {
  IExecutionControllerCallbacks,
  ICompletedToolExecution,
  ITurnOptions,
  IQueuedInput,
  TResumeQueuedTurnFn,
} from './interactive-session-execution-contracts.js';
import type { TForkSkillEnding } from './interactive-session-execution-events.js';
import type { SessionHistoryTracker } from './interactive-session-history-tracker.js';
import type { ICreatedInteractiveSession } from './interactive-session-init.js';
import type { LivePromptContentAccumulator } from './interactive-session-live-prompt-content.js';
import type { SessionSkillRouter } from './interactive-session-skill-router.js';
import type { IToolState } from './types.js';
import type { IExecutionResult, IUsageSnapshot } from './types.js';
import type { TExecutionWorkspaceUpdateCause } from '../background-tasks/index.js';
import type { ICommand, ICommandResult, ISkillExecutionResult } from '../commands/index.js';
import type { ISkillActivationEvent } from '../commands/skill-activation-events.js';
import type { IContextFileEntry } from '../context/context-file-tracker.js';
import type { IMemoryEvent } from '../memory/automatic-memory-types.js';
import type {
  IHistoryEntry,
  IRunTraceContext,
  TProviderCallObservation,
  TToolArgs,
} from '@robota-sdk/agent-core';
import type {
  IProviderCallTraceEntry,
  IToolBodyTraceEntry,
} from '@robota-sdk/agent-interface/analytics';
import type { IPeerTurnContext, TDriverId, TTurnSource } from '@robota-sdk/agent-interface/session';
import type { ICompactEvent, IToolAppViewRef } from '@robota-sdk/agent-interface/session';

export type { TTurnSource };

// The contracts live in their own file; re-exported here so importers of this module keep one
// import path.
export type {
  IExecutionControllerCallbacks,
  ITurnOptions,
  IQueuedInput,
  TResumeQueuedTurnFn,
  TSubmitFn,
} from './interactive-session-execution-contracts.js';

function randomOtelId(bytes: number): string {
  let id: string;
  do {
    id = randomHex(bytes);
  } while (!/[1-9a-f]/.test(id));
  return id;
}

export class SessionExecutionController {
  private completedToolExecutions: ICompletedToolExecution[] = [];
  /** The running owner turn's tool content capture, only while that turn runs with a tool gate on. */
  private liveToolCapture:
    | { readonly ownership: LiveToolCallOwnership; readonly content: LivePromptContentAccumulator }
    | undefined;
  readonly executionClaim: InteractiveExecutionClaimOwner;
  streamingText = '';
  flushTimer: ReturnType<typeof setTimeout> | null = null;
  activeTools: IToolState[] = [];
  /** The views of this session's finished model calls, read by a surface on demand. */
  readonly appViews = new ToolAppViewStore();
  /** The ids of direct calls running now: their events carry no view, whatever else is running. */
  readonly directCallIds = new Set<string>();
  /** Co-drive input queue (same-driver coalesces to the tail, cross-driver appends). */
  readonly pending = new PendingInputQueue({
    refuse: (turnId, reason) => this.turns.refuse(turnId, reason),
    fail: (turnId, error) => this.turns.fail(turnId, error),
    releaseWake: (wakeTaskId) => this.wakeTaskIds.delete(wakeTaskId),
  });
  /**
   * The driver id of the ACTIVE turn or direct runtime-tool call (null when idle) —
   * read at event-emit time for attribution, and by a surface routing a prompt to its own caller.
   */
  activeDriverId: TDriverId | null = null;
  /** The ACTIVE peer turn's reply route (undefined outside one) — what `peer_reply` answers. */
  activePeerTurn: IPeerTurnContext | undefined = undefined;
  shuttingDown = false;
  /** Stops the running turn or forked skill; there is one only while either runs. */
  private turnStop: AbortController | undefined;

  /** Background task ids with an in-flight wake turn (coalesces duplicate wakes). */
  readonly wakeTaskIds = new Set<string>();

  constructor(
    private readonly histTracker: SessionHistoryTracker,
    private readonly skillRouter: SessionSkillRouter,
    private readonly callbacks: IExecutionControllerCallbacks,
  ) {
    this.executionClaim = new InteractiveExecutionClaimOwner([
      () => this.callbacks.persistSession(),
      () => this.callbacks.emit('thinking', false),
      () => this.emitExecutionWorkspaceUpdated('main_thread'),
    ]);
  }

  /** The registry that makes `ITurnHandle.completed` able to promise it settles. */
  readonly turns = new TurnSettlerRegistry();

  /** Whether the turn or forked skill that runs now has been asked to stop. */
  get turnStopped(): boolean {
    return this.turnStop?.signal.aborted === true;
  }

  /**
   * Asks the running turn or forked skill to stop, whatever part of it runs. `Session.abort()` reaches
   * only a turn's model run, which starts after the prompt is prepared and is over before the turn is
   * finalized, and nothing of a fork, which runs in a session of its own.
   */
  stopTurn(): void {
    this.turnStop?.abort();
  }

  get executing(): boolean {
    return this.executionClaim.active;
  }

  /** The turn running now, until its usage observation is written; side calls inside it name it. */
  private runningTurnId: string | undefined;
  /** Records of units that ran inside the running turn, appended with the turn's trailing records. */
  private readonly turnTrailingRecords: IHistoryEntry[] = [];

  get currentTurnId(): string | undefined {
    return this.runningTurnId;
  }

  /** A side call inside a turn joins that turn's trailing records; any other is appended as it settles. */
  deferToRunningTurn(records: readonly IHistoryEntry[]): void {
    this.turnTrailingRecords.push(...records);
  }

  /**
   * The same tool-name -> `/command` projection `applyToolStart` reads live, exposed so the
   * history-replay projector can classify a STORED call's `commandName`/`internal` identically — the
   * mapping is a property of the session's current command registration, not of the moment a call ran.
   */
  get modelCommandToolNames(): ReadonlyMap<string, string> | undefined {
    return this.callbacks.modelCommandToolNames;
  }

  /** The HEAD queued prompt (next to run), or null — backward-compatible single-prompt read. */
  get pendingPrompt(): string | null {
    return this.pending.head;
  }

  /** Total queued inputs (0 when idle) — a co-drive "N queued" hint. */
  pendingCount(): number {
    return this.pending.size;
  }

  enqueuePending(entry: IQueuedInput): 'queued' | 'coalesced' | 'dropped' {
    return this.pending.enqueue(entry);
  }

  clearPendingQueue(): TDriverId[] {
    return this.pending.clear();
  }

  removePendingWake(wakeTaskId: string): boolean {
    return this.pending.removeWake(wakeTaskId);
  }

  failPendingQueue(error: Error): void {
    this.pending.failAll(error);
  }

  clearStreaming(): void {
    this.streamingText = '';
    this.activeTools = [];
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  flushStreaming(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  handleTextDelta(delta: string): void {
    this.streamingText += delta;
    this.callbacks.emit('text_delta', delta);
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
      }, STREAMING_FLUSH_INTERVAL_MS);
    }
  }

  private readonly providerCallListeners = new Set<
    (observation: TProviderCallObservation) => void
  >();

  /** The provider calls the session reports, handed to whoever is listening for the running turn. */
  handleProviderCall(observation: TProviderCallObservation): void {
    for (const listener of this.providerCallListeners) listener(observation);
  }

  private observeProviderCalls(
    listener: (observation: TProviderCallObservation) => void,
  ): () => void {
    this.providerCallListeners.add(listener);
    return () => void this.providerCallListeners.delete(listener);
  }

  handleCompactEvent(event: ICompactEvent): void {
    projectCompactEvent(this.histTracker, this.callbacks, event);
  }
  handleToolExecution(rawEvent: {
    type: 'start' | 'end';
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    executionId?: string;
    view?: IToolAppView;
  }): void {
    const { view, ...event } = rawEvent;
    const appView = this.keepAppView(event, view);
    if (event.type === 'end') {
      this.completedToolExecutions.push({
        name: event.toolName,
        args: event.toolArgs,
        success: event.success === true && event.denied !== true,
      });
      this.captureLiveToolContent(event);
    }
    this.activeTools = projectToolExecution(
      this.activeTools,
      this.histTracker.getHistory(),
      this.callbacks,
      (activeTools) => void (this.activeTools = activeTools),
      appView ? { ...event, appView } : event,
      event.type === 'start'
        ? advisorToolLineLabel(event.toolName, this.callbacks.getSession()?.getToolSchemas() ?? [])
        : undefined,
      event.type === 'start' ? this.callbacks.checkpointHistory : undefined,
    );
  }

  /**
   * Keeps the view of a finished model call for a surface to read on demand and returns the
   * reference the live `tool_end` carries instead of the document; undefined when nothing is kept.
   *
   * A direct call has no view: its result goes back to whoever made it (an app view calling its
   * server, `mcp serve`), and it is recognised by the id it was started with, not by which claim is
   * held, because a model's call can end while a direct call holds the claim. A view is kept only
   * for a call that is running here, so a stray end event occupies no slot, and a view that is not
   * well formed or does not fit is dropped. Best effort: it must never become a tool failure.
   */
  private keepAppView(
    event: { type: 'start' | 'end'; executionId?: string },
    view: unknown,
  ): IToolAppViewRef | undefined {
    if (view === undefined || event.type !== 'end') return undefined;
    const { executionId } = event;
    if (typeof executionId !== 'string' || this.directCallIds.has(executionId)) return undefined;
    try {
      if (!this.activeTools.some((tool) => tool.executionId === executionId && tool.isRunning)) {
        return undefined;
      }
      const kept = pickToolAppView(view);
      if (kept === undefined) return undefined;
      const viewId = randomId();
      if (!this.appViews.put(viewId, kept)) return undefined;
      return { viewId, sourceId: kept.sourceId, resourceUri: kept.resourceUri };
    } catch {
      // Keeping a view is best effort and must never become a tool failure.
      return undefined;
    }
  }

  /**
   * Ends a direct call's claim and starts the input that queued up behind it, as the end of a turn
   * does: a submission or wake that arrived while the call held the claim is not left waiting for
   * the next unrelated turn.
   */
  completeRuntimeTool(claim: IExecutionClaim, resumeQueuedTurn: TResumeQueuedTurnFn): void {
    this.executionClaim.complete(claim, () => this.drainPendingQueue(resumeQueuedTurn));
  }

  /** Opt-in content of one of the running turn's own calls; never throws into the tool wrapper. */
  private captureLiveToolContent(event: {
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    executionId?: string;
  }): void {
    const capture = this.liveToolCapture;
    if (!capture || typeof event.executionId !== 'string') return;
    try {
      const denied = event.denied === true;
      if (!capture.ownership.claim(event.executionId, denied)) return;
      capture.content.addToolCall({
        callId: event.executionId,
        name: event.toolName,
        outcome: denied ? 'denied' : event.success === true ? 'success' : 'failure',
        ...(event.toolArgs !== undefined ? { args: event.toolArgs } : {}),
        ...(!denied ? { output: event.toolResultData ?? '' } : {}),
      });
    } catch {
      // Content capture is best effort and must never become a tool failure.
    }
  }

  emitExecutionWorkspaceUpdated(cause: TExecutionWorkspaceUpdateCause, entryId?: string): void {
    const session = this.callbacks.getSession();
    if (!session) return;
    this.callbacks.emit('execution_workspace_event', {
      type: 'execution_workspace_updated',
      cause,
      ...(entryId ? { entryId } : {}),
      snapshot: this.callbacks.getExecutionWorkspaceSnapshot(),
    });
  }

  // `protected`, not `private`: the queue's resubmission path is what settles a queued caller's
  // handle, and a case that drives it directly is the only way to reach the throw-on-resubmit
  // outcome without standing up a whole session and a real shutdown race. A subclass is what the
  // modifier permits — the same reasoning the settles suite already applies to `enqueuePending`.
  protected drainPendingQueue(resumeQueuedTurn: TResumeQueuedTurnFn): void {
    if (!this.shuttingDown && this.pending.size > 0) {
      // Dequeue the HEAD (submission order); resubmit it. Its wakeTaskId is NOT released here — the turn it
      // starts will release it on completion (or `clearPendingQueue` if aborted).
      const head = this.pending.shift() as IQueuedInput;
      // Resume the complete accepted entry through the private execution path. The
      // entry's own required id is what every settle point uses; public submit is never re-entered.
      // Start in this tick: deferring leaves `executing === false`, letting a public submission
      // start before the queued turn claims continuous execution ownership.
      let resumed: Promise<void>;
      try {
        resumed = resumeQueuedTurn(head);
      } catch (error) {
        this.turns.fail(head.turnId, error instanceof Error ? error : new Error(String(error)));
        return;
      }
      void resumed.catch((error: unknown) => {
        this.turns.fail(head.turnId, error instanceof Error ? error : new Error(String(error)));
      });
    }
  }

  async executePrompt(
    submittedInput: string,
    displayInput: string | undefined,
    rawInput: string | undefined,
    agentsFileEntries: IContextFileEntry[],
    projectNotesFileEntries: IContextFileEntry[],
    rebuildSystemMessage: ICreatedInteractiveSession['rebuildSystemMessage'] | null,
    setEntries: (agents: IContextFileEntry[], claude: IContextFileEntry[]) => void,
    resumeQueuedTurn: TResumeQueuedTurnFn,
    turnId: string,
    turnOptions: ITurnOptions = {},
  ): Promise<void> {
    // Claim synchronously before any await so a concurrent submit queues rather than also
    // starting.
    let executionClaim: IExecutionClaim;
    try {
      executionClaim = this.executionClaim.acquire('prompt');
    } catch (error) {
      this.turns.fail(turnId, error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
    const stop = new AbortController();
    this.turnStop = stop;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.turnStop = undefined;
      this.activeDriverId = null; // Turn ended — events after this are not turn-authored
      this.activePeerTurn = undefined;
      // The wake for this task id is no longer in flight; allow future wakes to inject.
      if (turnOptions.wakeTaskId !== undefined) this.wakeTaskIds.delete(turnOptions.wakeTaskId);
      this.executionClaim.complete(executionClaim, () => this.drainPendingQueue(resumeQueuedTurn));
    };
    try {
      await this.runPromptTurn(
        submittedInput,
        displayInput,
        rawInput,
        agentsFileEntries,
        projectNotesFileEntries,
        rebuildSystemMessage,
        setEntries,
        stop.signal,
        release,
        turnId,
        turnOptions,
      );
    } catch (error) {
      this.turns.fail(turnId, error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      // The turn releases the session itself as it ends. A listener that throws while the turn is
      // finalized must not leave it held: whoever waits for the turn would wait for ever.
      release();
    }
  }

  /** Runs one turn on the claimed session, and calls `release` as the last thing it does. */
  private async runPromptTurn(
    submittedInput: string,
    displayInput: string | undefined,
    rawInput: string | undefined,
    agentsFileEntries: IContextFileEntry[],
    projectNotesFileEntries: IContextFileEntry[],
    rebuildSystemMessage: ICreatedInteractiveSession['rebuildSystemMessage'] | null,
    setEntries: (agents: IContextFileEntry[], claude: IContextFileEntry[]) => void,
    stop: AbortSignal,
    release: () => void,
    turnId: string,
    turnOptions: ITurnOptions,
  ): Promise<void> {
    let input = submittedInput;
    // Which submission this turn belongs to; the handle minted then settles here.
    // Capture the ACTIVE turn's driver so event/prompt emitters can attribute to it.
    this.activeDriverId = turnOptions.driverId ?? null;
    this.activePeerTurn = turnOptions.turnSource === 'peer' ? turnOptions.peer : undefined;
    this.runningTurnId = turnId;
    this.completedToolExecutions = [];
    // Stash the completed turn's result so post-turn capture can run in the `finally`
    // BEFORE persistSession() (awaiting inside `onComplete` would not order there — it is not awaited).
    let completedResult: IExecutionResult | undefined;
    // What this turn ended with. `completedResult` cannot stand in — it is the
    // COMPLETED path only, and a handle must settle for an interrupted turn too.
    let terminalResult: IExecutionResult | undefined;
    // What its calls spent, however the turn ended: a failed one has no result to carry it.
    let turnUsage: IUsageSnapshot | undefined;
    let turnError: Error | undefined;
    // The error the turn ran into, held until its record is complete.
    let failure: Error | undefined;
    let turnOutcome: 'success' | 'failure' | 'interrupted' = 'failure';
    let promptRoot:
      | {
          startedAt: string;
          startedAtMs: number;
          endedAt?: string;
          outcome?: 'success' | 'failure' | 'interrupted';
          traceId: string;
          spanId: string;
        }
      | undefined;
    const providerCallEntries: IHistoryEntry<IProviderCallTraceEntry>[] = [];
    // Every call of the turn, so its usage is charged to the models that actually answered.
    const turnCalls: TProviderCallObservation[] = [];
    const seenProviderCallIds = new Set<string>();
    const toolBodyEntries: IHistoryEntry<IToolBodyTraceEntry>[] = [];
    const liveTrace = this.callbacks.livePromptTrace ? new LivePromptTraceAccumulator() : undefined;
    // Opt-in content: only with a host content port, a gate on, and an owner-typed turn.
    const liveContent = createLivePromptContentAccumulator(this.callbacks.livePromptTrace, {
      turnSource: turnOptions.turnSource ?? 'user',
      driverId: turnOptions.driverId,
    });
    // Tool content needs to know which calls are this turn's own; only then is ownership tracked.
    const toolOwnership = liveContent?.capturesTools ? new LiveToolCallOwnership() : undefined;
    const toolSpanIds = new Map<string, string>();
    this.liveToolCapture =
      toolOwnership && liveContent ? { ownership: toolOwnership, content: liveContent } : undefined;
    const closePromptRoot = (outcome: 'success' | 'failure' | 'interrupted'): void => {
      if (!promptRoot || promptRoot.endedAt) return;
      promptRoot.endedAt = new Date(Math.max(Date.now(), promptRoot.startedAtMs)).toISOString();
      promptRoot.outcome = outcome;
    };
    let ephemeralSystemContext: string | undefined;
    // Recall runs before the turn's own messages reach history — stash events, record in `finally`.
    let pendingMemoryEvents: IMemoryEvent[] = [];
    try {
      this.skillRouter.beginTurnSkillActivation(turnId, turnOptions.signal);
      turnOptions.signal?.throwIfAborted();
      if (turnOptions.preparePrompt) {
        input = (await unlessStopped(turnOptions.preparePrompt(), stop)) ?? input;
      }
      turnOptions.signal?.throwIfAborted();
      await checkAndRefreshContextIfStale(
        agentsFileEntries,
        projectNotesFileEntries,
        rebuildSystemMessage,
        this.callbacks.getProjectAccess(),
        setEntries,
        () => this.callbacks.getSessionOrThrow(),
        (event: string, payload: unknown) => this.callbacks.emit(event, payload),
      );
      this.clearStreaming();
      // Surface the turn origin so consumers (hooks, TUI) can distinguish a human
      // prompt from an agent-wakeup re-entry.
      this.callbacks.emit('turn_source', turnOptions.turnSource ?? 'user');
      this.callbacks.emit('user_message', displayInput ?? input);
      if (turnOptions.textAttachments?.length) this.callbacks.setAttachmentTitleInput?.(input);
      // What the owner typed, recorded after the message is on the channel.
      this.callbacks.recordPrompt?.({
        input,
        rawInput,
        turnSource: turnOptions.turnSource ?? 'user',
        driverId: turnOptions.driverId,
      });
      liveContent?.addPrompt(rawInput ?? input);
      this.callbacks.emit('thinking', true);
      this.histTracker.resetUsedMemoryReferences(); // Before recall — old order lost it
      if (this.callbacks.recallMemory) {
        try {
          const recalled = await this.callbacks.recallMemory(input);
          if (recalled.context.trim().length > 0) ephemeralSystemContext = recalled.context;
          pendingMemoryEvents = recalled.events;
        } catch {
          // allow-fallback: per-turn recall is best-effort over the always-present startup memory; a recall
          // error skips ephemeral injection and the turn proceeds normally (declared degradation).
          ephemeralSystemContext = undefined;
        }
      }
      const startedAtMs = Date.now();
      promptRoot = {
        startedAt: new Date(startedAtMs).toISOString(),
        startedAtMs,
        traceId: randomOtelId(16),
        spanId: randomOtelId(8),
      };
      const traceContext = this.promptTraceContext(promptRoot);
      await unlessStopped(this.skillRouter.validateTurnSkillActivations(turnId), stop);
      await executePromptTurn(input, displayInput, rawInput, {
        ...(turnOptions.textAttachments !== undefined && {
          textAttachments: turnOptions.textAttachments,
        }),
        providerErrorGuidance: this.callbacks.providerErrorGuidance,
        promptFileReferenceTag: this.callbacks.promptFileReferenceTag,
        turnSource: turnOptions.turnSource,
        ...(turnOptions.peer !== undefined ? { peer: turnOptions.peer } : {}),
        ...promptTurnAttribution(ephemeralSystemContext, turnOptions.driverId),
        ...(turnOptions.signal ? { signal: turnOptions.signal } : {}),
        stop,
        ...(traceContext ? { traceContext } : {}),
        getSession: () => this.callbacks.getSessionOrThrow(),
        getCwd: () => this.callbacks.getCwd(),
        getProjectAccess: () => this.callbacks.getProjectAccess(),
        getHistory: () => this.histTracker.getHistory(),
        getContextReferences: () => this.histTracker.listInjectionContextReferences(),
        getActiveTools: () => this.activeTools,
        recordContextReferenceUsage: (r) => this.histTracker.recordContextReferenceUsage(r),
        recordPromptContextReferences: (r) => this.histTracker.recordPromptContextReferences(r),
        beginEditCheckpointTurn: (p) => this.histTracker.beginEditCheckpointTurn(p),
        flushStreaming: () => this.flushStreaming(),
        clearStreaming: () => this.clearStreaming(),
        getStreamingText: () => this.streamingText,
        ...(toolOwnership
          ? {
              onToolCallObserved: (
                id: string,
                phase: Parameters<LiveToolCallOwnership['observe']>[1],
              ) => toolOwnership.observe(id, phase),
            }
          : {}),
        onWorkspaceUpdated: () => this.emitExecutionWorkspaceUpdated('main_thread'),
        onComplete: (result: IExecutionResult) => {
          closePromptRoot('success');
          completedResult = result; // stash for post-turn capture in the `finally`
          terminalResult = result;
          turnUsage = result.usage;
          liveContent?.addResponse(result.response, false);
          turnOutcome = 'success';
        },
        observeProviderCalls: (listener) => this.observeProviderCalls(listener),
        onProviderCallCompleted: (observation) => {
          // A call reported twice is still one call.
          if (!turnCalls.some((call) => call.callId === observation.callId)) {
            turnCalls.push(observation);
          }
          if (!promptRoot || observation.kind !== 'call' || observation.source.kind === 'side') {
            return;
          }
          // Core mints the call ID before every call and the span ID is derived from it, so the span
          // a provider was told is its parent is the span exported here. A call whose ID yields no
          // span ID has no span it could have been told about, and is counted as omitted rather
          // than invented.
          if (seenProviderCallIds.has(observation.callId)) return;
          seenProviderCallIds.add(observation.callId);
          const projected = toProviderCallTraceEntry(observation, promptRoot);
          if (projected === undefined) {
            liveTrace?.omit({ provider: 1, tool: 0 });
            return;
          }
          const entry: IHistoryEntry<IProviderCallTraceEntry> = {
            id: `provider_call_trace_${randomOtelId(8)}`,
            timestamp: new Date(),
            category: 'event',
            type: 'provider-call-trace',
            data: projected.data,
          };
          providerCallEntries.push(entry);
          // The request ID is live-only: the persisted entry above never has it, and the live
          // projection re-validates its shape before export.
          liveTrace?.addProvider({
            ...projected.data,
            ...(projected.requestId !== undefined
              ? { providerRequestId: projected.requestId }
              : {}),
          });
        },
        onToolBodyCompleted: (observation) => {
          if (!promptRoot) return;
          // The span is derived from the body ID core minted, the same derivation the tool used for
          // any parent it propagated. A body without a usable one is counted, never given an
          // invented span a server could not have been told about.
          const spanId =
            observation.toolBodyId === undefined
              ? undefined
              : spanIdFromMintedId(observation.toolBodyId);
          if (spanId === undefined || !isMintedSpanId(spanId)) {
            liveTrace?.omit({ provider: 0, tool: 1 });
            return;
          }
          const entry: IHistoryEntry<IToolBodyTraceEntry> = {
            id: `tool_body_trace_${randomOtelId(8)}`,
            timestamp: new Date(),
            category: 'event',
            type: 'tool-body-trace',
            data: {
              traceId: promptRoot.traceId,
              parentSpanId: promptRoot.spanId,
              spanId,
              startedAt: observation.startedAt,
              endedAt: observation.endedAt,
              outcome: observation.outcome,
            },
          };
          toolBodyEntries.push(entry);
          if (entry.data) {
            const toolCallId = observation.toolCallId;
            if (toolCallId !== undefined && typeof toolCallId !== 'string') {
              liveTrace?.omit({ provider: 0, tool: 1 });
            } else {
              // Like the call ID, the tool name is live-only: the persisted entry above never has it.
              const toolName = observation.toolName;
              const accepted = liveTrace?.addTool({
                ...entry.data,
                ...(toolCallId !== undefined ? { toolCallId } : {}),
                ...(typeof toolName === 'string' ? { toolName } : {}),
              });
              // A tool item joins the span only when the exported trace kept it; else the root.
              if (accepted && typeof toolCallId === 'string' && !toolSpanIds.has(toolCallId)) {
                toolSpanIds.set(toolCallId, entry.data.spanId);
              }
            }
          }
        },
        onToolPermissionDecided: (observation) => {
          if (!promptRoot) return;
          const toolCallId = observation.toolCallId;
          if (toolCallId !== undefined && typeof toolCallId !== 'string') {
            liveTrace?.omit({ provider: 0, tool: 0, permission: 1 });
          } else {
            liveTrace?.addPermission({
              traceId: promptRoot.traceId,
              parentSpanId: promptRoot.spanId,
              decidedAt: observation.decidedAt,
              decision: observation.decision,
              ...(toolCallId !== undefined ? { toolCallId } : {}),
            });
          }
        },
        onCompletionsOmitted: (counts) => liveTrace?.omit({ provider: 0, ...counts }),
        onQueueSummary: (summary) => liveTrace?.setQueueSummary(summary),
        onInterrupted: (result: IExecutionResult) => {
          closePromptRoot('interrupted');
          // An interrupted turn RAN — resolve, do not reject.
          terminalResult = result;
          turnUsage = result.usage;
          liveContent?.addResponse(result.response, true);
          turnOutcome = 'interrupted';
        },
        onError: (err, usage) => {
          closePromptRoot('failure');
          turnError = err;
          failure = err;
          turnUsage = usage;
        },
        onContextUpdate: () => {
          this.callbacks.emit('context_update', this.callbacks.getContextState());
        },
      });
    } catch (error) {
      closePromptRoot('failure');
      // Preserve pre-execution failures instead of replacing the real cause.
      turnError = error instanceof Error ? error : new Error(String(error));
      throw error;
    } finally {
      for (const error of this.skillRouter.endTurnSkillActivation(turnId)) {
        try {
          this.callbacks.emit('error', error);
        } catch (notificationError) {
          turnError =
            notificationError instanceof Error
              ? notificationError
              : new Error(String(notificationError));
          terminalResult = undefined;
        }
      }
      this.liveToolCapture = undefined;
      if (
        liveTrace &&
        promptRoot?.endedAt &&
        promptRoot.outcome &&
        this.callbacks.livePromptTrace
      ) {
        try {
          enqueueLivePromptTrace(
            this.callbacks.livePromptTrace,
            liveTrace.finish({
              sessionId: this.callbacks.getSessionOrThrow().getSessionId(),
              turnId,
              root: {
                traceId: promptRoot.traceId,
                spanId: promptRoot.spanId,
                startedAt: promptRoot.startedAt,
                endedAt: promptRoot.endedAt,
                outcome: promptRoot.outcome,
              },
            }),
          );
        } catch {
          reportLivePromptTraceProjectionFailure(this.callbacks.livePromptTrace);
        }
      }
      if (liveContent && promptRoot?.endedAt && this.callbacks.livePromptTrace) {
        enqueueLivePromptContent(
          this.callbacks.livePromptTrace,
          liveContent,
          {
            traceId: promptRoot.traceId,
            spanId: promptRoot.spanId,
            endedAt: promptRoot.endedAt,
          },
          toolSpanIds,
        );
      }
      try {
        await this.histTracker.finalizeEditCheckpointTurn();
      } catch (error) {
        this.callbacks.emit('error', error instanceof Error ? error : new Error(String(error)));
      }
      // Turn's own messages are already in history now, so this renders after them.
      for (const event of pendingMemoryEvents) this.histTracker.recordMemoryEvent(event);
      // Post-turn auto-capture, awaited here so its events land in THIS turn's record.
      await capturePostTurnMemory({
        capture: this.callbacks.captureMemory,
        completedResult,
        turnSource: turnOptions.turnSource,
        userMessage: displayInput ?? input,
        record: (event) => this.histTracker.recordMemoryEvent(event),
        onError: (error) => this.callbacks.emit('error', error),
      });
      for (const entry of providerCallEntries) this.histTracker.getHistory().push(entry);
      for (const entry of toolBodyEntries) this.histTracker.getHistory().push(entry);
      // Units that ran inside this turn close it; one settling after this is recorded as it settles.
      this.runningTurnId = undefined;
      for (const entry of this.turnTrailingRecords.splice(0)) {
        this.histTracker.getHistory().push(entry);
      }
      recordUsageObservation(this.histTracker.getHistory(), this.callbacks.getSessionOrThrow(), {
        turnId,
        outcome: turnOutcome,
        ...(promptRoot?.endedAt
          ? {
              promptExecutionStartedAt: promptRoot.startedAt,
              promptExecutionEndedAt: promptRoot.endedAt,
              promptExecutionOutcome: promptRoot.outcome,
              promptExecutionTraceId: promptRoot.traceId,
              promptExecutionSpanId: promptRoot.spanId,
            }
          : {}),
        ...(turnOptions.driverId ? { driverId: turnOptions.driverId } : {}),
        ...(turnOptions.surface ? { surface: turnOptions.surface } : {}),
        ...(turnUsage ? { usage: turnUsage } : {}),
        attribution: attributeTurnModels(turnCalls),
      });
      // Whoever hears that the turn failed can already read what it spent, as on its other endings.
      if (failure !== undefined) turnError = this.announceTurnError(failure);
      if (turnOptions.wakeTaskId !== undefined && this.callbacks.onWakeTurnFinalizing) {
        try {
          const ending = await this.callbacks.onWakeTurnFinalizing(
            turnOptions.wakeTaskId,
            terminalResult,
            turnOutcome,
            this.completedToolExecutions,
          );
          if (ending !== undefined) turnOutcome = ending;
        } catch (error) {
          turnError = error instanceof Error ? error : new Error(String(error));
          terminalResult = undefined;
          this.callbacks.emit('error', turnError);
        }
      }
      // Observers (including the TUI) see the completed history only after the durable wake
      // transition and its cadence receipt have succeeded. Never announce success then fail it.
      if (terminalResult !== undefined) {
        try {
          emitTerminalTurnEvent(this.callbacks, turnOutcome, terminalResult);
        } catch (error) {
          terminalResult = undefined;
          turnError = this.announceTurnError(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
      // Settled BEFORE draining, in the `finally` that always runs — so a caller is
      // answered by ITS turn, and a turn that threw where onError never saw still settles.
      if (terminalResult !== undefined) this.turns.settle(turnId, terminalResult);
      else this.turns.fail(turnId, turnError ?? new Error('the turn ended without a result'));
      release();
    }
  }

  /** Emit a turn's error, and return what its handle rejects with: a listener that throws adds to it. */
  private announceTurnError(error: Error): Error {
    try {
      this.callbacks.emit('error', error);
      return error;
    } catch (notificationError) {
      return new AggregateError([error, notificationError], 'Turn completion notification failed');
    }
  }

  /**
   * The trace a prompt's provider calls and child processes carry, only while that prompt's root
   * exists and only when the host configured origins or subprocess classes. Built per prompt, so no
   * other run can inherit it.
   */
  private promptTraceContext(promptRoot: {
    traceId: string;
    spanId: string;
  }): IRunTraceContext | undefined {
    const port = this.callbacks.livePromptTrace;
    const allowedOrigins = port?.traceContextPropagation?.allowedOrigins ?? [];
    const subprocessClasses = port?.traceContextPropagation?.subprocesses ?? [];
    if (!port || (allowedOrigins.length === 0 && subprocessClasses.length === 0)) return undefined;
    return {
      traceId: promptRoot.traceId,
      parentSpanId: promptRoot.spanId,
      allowedOrigins: [...allowedOrigins],
      ...(subprocessClasses.length > 0 ? { subprocessClasses: [...subprocessClasses] } : {}),
      ...(allowedOrigins.length > 0
        ? {
            onPropagationUnavailable: (providerId: string) =>
              reportTraceContextUnavailable(port, providerId),
          }
        : {}),
    };
  }

  async executeForkSkillCommand(
    skill: ICommand,
    args: string,
    displayInput: string | undefined,
    qualifiedName: string | undefined,
    invocation: ISkillActivationEvent['invocation'],
    resumeQueuedTurn: TResumeQueuedTurnFn,
    /** The command's own cancellation, so cancelling it stops the fork it runs. */
    signal?: AbortSignal,
  ): Promise<ISkillExecutionResult> {
    if (this.executing) {
      throw new Error('Cannot execute fork skill while another prompt is running.');
    }
    // The shutdown that began meanwhile found no fork to stop, so none starts after it.
    if (this.shuttingDown) throw new Error('Interactive session is shutting down.');
    // A command cancelled before its fork starts leaves no trace in the conversation.
    signal?.throwIfAborted();
    const executionClaim = this.executionClaim.acquire('fork-skill');
    const stop = new AbortController();
    this.turnStop = stop;

    try {
      if (skill.skillContentLoader) this.skillRouter.beginTurnSkillActivation(executionClaim.id);
      this.clearStreaming();
      this.callbacks.emit('thinking', true);
      this.histTracker.append(
        messageToHistoryEntry(createUserMessage(displayInput ?? `/${skill.name}`)),
      );
      this.emitExecutionWorkspaceUpdated('main_thread');
      const result = await this.skillRouter.executeSkillWithActivation(
        skill,
        args,
        invocation,
        qualifiedName,
        signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]),
      );
      await this.applyForkSkillResult(result.result ?? '(empty response)');
      return result;
    } catch (err) {
      // The caller cancelled: that is the command's outcome, not a failure to report as an error.
      if (signal?.aborted === true) throw signal.reason;
      if (stop.signal.aborted) {
        this.endForkSkill({ kind: 'interrupted' });
        return { mode: 'fork', result: '' };
      }
      // allow-fallback: fork-skill errors must not crash the main execution thread
      const error = err instanceof Error ? err : new Error(String(err));
      this.histTracker.append(
        messageToHistoryEntry(
          createSystemMessage(
            `Error: ${humanizeApiError(error, this.callbacks.providerErrorGuidance)}`,
          ),
        ),
      );
      this.callbacks.emit('error', error);
      return { mode: 'fork', result: '' };
    } finally {
      try {
        if (skill.skillContentLoader) {
          for (const error of this.skillRouter.endTurnSkillActivation(executionClaim.id))
            this.callbacks.emit('error', error);
        }
      } finally {
        this.turnStop = undefined;
        this.executionClaim.complete(executionClaim, () =>
          this.drainPendingQueue(resumeQueuedTurn),
        );
      }
    }
  }

  async executeForegroundCommand(
    execute: () => Promise<ICommandResult>,
    resumeQueuedTurn: TResumeQueuedTurnFn,
  ): Promise<ICommandResult> {
    let executionClaim: IExecutionClaim;
    try {
      executionClaim = this.executionClaim.acquire('foreground-command');
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      this.clearStreaming();
      this.callbacks.emit('thinking', true);
      this.emitExecutionWorkspaceUpdated('main_thread');
      const result = await execute();
      this.callbacks.emit('context_update', this.callbacks.getContextState());
      return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return { success: false, message: `Error: ${errMsg}` };
    } finally {
      this.executionClaim.complete(executionClaim, () => this.drainPendingQueue(resumeQueuedTurn));
    }
  }

  async applyForkSkillResult(result: string): Promise<void> {
    this.endForkSkill({ kind: 'complete', response: result });
  }

  private endForkSkill(ending: TForkSkillEnding): void {
    projectForkSkillEnding(
      ending,
      this.activeTools,
      this.histTracker,
      this.callbacks,
      () => this.flushStreaming(),
      () => this.clearStreaming(),
    );
  }
}

/**
 * A step that prepares a turn. A stop also ends what the step reads from, such as a skill's activation:
 * how the step then fails says nothing, since the stopped turn ends as interrupted before its model run.
 */
async function unlessStopped<T>(step: Promise<T>, stop: AbortSignal): Promise<T | undefined> {
  try {
    return await step;
  } catch (error) {
    if (!stop.aborted) throw error;
    return undefined;
  }
}

function emitTerminalTurnEvent(
  callbacks: IExecutionControllerCallbacks,
  outcome: 'success' | 'failure' | 'interrupted',
  result: IExecutionResult,
): void {
  callbacks.emit(outcome === 'interrupted' ? 'interrupted' : 'complete', result);
}
