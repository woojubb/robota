import { requireTimerLimit } from '@robota-sdk/agent-core';
import { BackgroundTaskError, type ISubagentJobStart } from '@robota-sdk/agent-executor';

import {
  isSubagentWorkerChildMessage,
  type ISubagentWorkerPermissionRequestMessage,
  type ISubagentWorkerResultMessage,
  type ISubagentWorkerStartPayload,
  type TSubagentWorkerPermissionResult,
  type TSubagentWorkerWireValue,
} from './child-process-subagent-ipc.js';
import {
  cancelChildProcess,
  handleWorkerMessage,
  readChildStderrTail,
  sendWorkerMessage,
  type IChildProcessRuntime,
} from './child-process-subagent-transport.js';

import type { TToolArgs } from '@robota-sdk/agent-core';
import type {
  IBackgroundTaskDeniedToolCalls,
  ISubagentJobResult,
  TBackgroundTaskPermissionDenialReason,
} from '@robota-sdk/agent-interface/execution';

/**
 * How long a spawned worker may take to say anything at all. Generous — it covers process
 * start plus module load of a bundled CLI — but finite, because the alternative is a silent hang.
 */
const DEFAULT_HANDSHAKE_BUDGET_MS = 30_000;

/** How long a worker's channel and stderr may stay open after its exit before its job is judged. */
const EXIT_CLOSE_BUDGET_MS = 5_000;

/**
 * Cancels a spawned child that will never be sent `start` — the job failed between the spawn and the
 * send — on the path a timeout takes: the IPC cancel, then signals after the grace. Resolves once it
 * has exited; never rejects, since a child that cannot be signalled is already gone.
 */
export function cancelUnstartedChild(runtime: IChildProcessRuntime): Promise<void> {
  return cancelChildProcess(runtime, 'Subagent worker was not started').catch(() => undefined);
}

export interface ICancellationResult {
  promise: Promise<ISubagentJobResult>;
  reject(reason?: string): void;
}

export interface IChildProcessSubagentResultOptions {
  runtime: IChildProcessRuntime;
  /** Milliseconds the worker may take to say anything, as the runner checked it. */
  handshakeBudgetMs?: number;
  /**
   * A PROMISE, because part of the payload cannot be known synchronously — projecting the
   * parent's sandbox means asking it for a snapshot, and `snapshot()` is async. `start()` must stay
   * synchronous (it returns a handle the caller cancels), so the await happens HERE, between the
   * child saying `ready` and the parent sending `start`, which is the one point where waiting costs
   * nothing that was not already being waited for.
   */
  payload: Promise<ISubagentWorkerStartPayload>;
  resolveTranscriptPath: (job: ISubagentJobStart) => string | undefined;
  /**
   * The payload as it is sent, called in the same turn as the send: what can change between building
   * the payload and sending it (the grant a sealing parent's child gets) is read here. A throw fails
   * the job, and nothing is sent.
   */
  beforeStart?: (payload: ISubagentWorkerStartPayload) => ISubagentWorkerStartPayload;
  /**
   * The job hands the child a record (`resumeHeld`), so it reports each save of it: those reports are
   * the parent's own listener's (`followForkRecordSaves`). Absent, such a report fails the job like
   * any other message this parent did not ask for.
   */
  followsRecordSaves?: true;
  /**
   * How a child's own tool call gets a human's yes/no — the parent session's own
   * approver, already bound to this job's requester identity by the caller. Absent ⇒ the parent has
   * no approver attached (print mode / a truly headless run): every request from the child is denied
   * immediately, the same fail-closed default the enforcer already applies with no approver.
   */
  permissionApprover?: (
    toolName: string,
    toolArgs: TToolArgs,
    signal: AbortSignal,
  ) => Promise<TSubagentWorkerPermissionResult>;
  /**
   * Owned by the caller so `cancel()` can abort it the moment cancellation is REQUESTED, not only once
   * this controller later settles — a still-parked permission ask must not outlive the decision to stop
   * the task by however long the child takes to confirm it. This controller also aborts it on its own
   * settlement, so a child that crashes or finishes normally cannot leave one hanging either.
   */
  permissionAbort: AbortController;
}

export function createChildProcessSubagentResult(
  options: IChildProcessSubagentResultOptions,
): Promise<ISubagentJobResult> {
  return new Promise<ISubagentJobResult>((resolve, reject) => {
    new ChildProcessSubagentResultController(options, resolve, reject).start();
  });
}

class ChildProcessSubagentResultController {
  private settled = false;
  private started = false;
  private ready = false;
  private readonly timeoutTimer?: ReturnType<typeof setTimeout>;
  private readonly handshakeTimer: ReturnType<typeof setTimeout>;
  /** Gives the "no result" verdict a worker's exit is waiting for, once both its pipes have closed. */
  private exitVerdict?: () => void;
  private exitVerdictTimer?: ReturnType<typeof setTimeout>;
  private readonly handshakeBudgetMs: number;
  /** The start payload, or `undefined` when building it failed and the job was already rejected. */
  private readonly payload: Promise<ISubagentWorkerStartPayload | undefined>;
  /** How many of this job's tool calls were refused, and why — for the final result. */
  private readonly deniedToolCallCounts: Record<TBackgroundTaskPermissionDenialReason, number> = {
    'no-approver': 0,
    'denied-by-person': 0,
    'approver-error': 0,
    cancelled: 0,
  };
  /**
   * Every `answerPermissionRequest` call currently in flight, by its
   * `requestId`. Settlement awaits these before building the final result, so a request the
   * settlement's own abort just denied is COUNTED before `deniedToolCalls` is read — the abort and
   * the count would otherwise land on different ticks, and the result could be built from the count
   * as it stood a moment too early.
   */
  private readonly pendingPermissionRequests = new Map<string, Promise<void>>();

  constructor(
    private readonly options: IChildProcessSubagentResultOptions,
    private readonly resolve: (result: ISubagentJobResult) => void,
    private readonly reject: (error: Error) => void,
  ) {
    // The runner refused a budget no timer holds when it was made.
    this.handshakeBudgetMs = options.handshakeBudgetMs ?? DEFAULT_HANDSHAKE_BUDGET_MS;
    // The payload's failure handler is attached HERE, not in `startWorker`, which may be
    // several ticks away — the child has to say `ready` first. A payload that cannot be BUILT (a
    // sandbox whose `snapshot()` throws) fails the job either way, but without this the rejection
    // surfaces as an unhandled one before anything consumed it. `undefined` means "already
    // reported": there is nothing left to send, and sending a partial payload would start a child
    // that looks sandboxed while sharing none of the parent's state.
    this.payload = options.payload.catch((error) => {
      this.cancelThenRejectOnce(error instanceof Error ? error : new Error(String(error)));
      return undefined;
    });
    this.timeoutTimer = createTimeoutTimer(this.options.runtime, (error) => this.rejectOnce(error));
    // A worker that never answers must not hang the parent forever. The worker entry re-executes
    // the host artifact, so a caller who wires `workerEntry` to something that is not an agent
    // entry gets a second copy of their app with an IPC channel and no `ready` — and
    // `request.timeoutMs` is optional, so without this the wait is unbounded.
    this.handshakeTimer = setTimeout(() => {
      if (this.ready || this.settled) return;
      void cancelChildProcess(this.options.runtime, 'Subagent worker never signalled ready');
      this.rejectOnce(
        new BackgroundTaskError(
          'runner',
          `Subagent worker never signalled ready within ${this.handshakeBudgetMs}ms. ` +
            'Its entry must dispatch worker mode before starting the host application.',
        ),
      );
    }, this.handshakeBudgetMs);
    this.handshakeTimer.unref?.();
  }

  start(): void {
    const { child } = this.options.runtime;
    child.on('message', this.onMessage);
    child.on('error', this.onError);
    child.on('exit', this.onExit);
    child.once('spawn', () => {
      setImmediate(this.startWorker);
    });
  }

  private readonly startWorker = (): void => {
    if (this.started) return;
    this.started = true;
    const { child } = this.options.runtime;
    void this.payload
      .then((payload) => {
        if (payload === undefined) return undefined;
        const sent = this.options.beforeStart?.(payload) ?? payload;
        return sendWorkerMessage(child, { type: 'start', payload: sent });
      })
      .catch((error) => {
        this.cancelThenRejectOnce(error instanceof Error ? error : new Error(String(error)));
      });
  };

  private readonly onMessage = (message: TSubagentWorkerWireValue): void => {
    if (!isSubagentWorkerChildMessage(message)) {
      this.stopAndRejectOnce(
        new BackgroundTaskError('runner', 'Received malformed subagent worker message'),
      );
      return;
    }
    if (message.type === 'record_saved' && this.options.followsRecordSaves !== true) {
      this.stopAndRejectOnce(
        new BackgroundTaskError('runner', 'Received a record save this job did not hand over'),
      );
      return;
    }
    // Any well-formed child message proves the entry reached worker mode.
    this.ready = true;
    clearTimeout(this.handshakeTimer);
    const { job } = this.options.runtime;
    handleWorkerMessage(
      message,
      this.startWorker,
      this.resolveOnce,
      this.rejectOnce,
      job.emit,
      this.onPermissionRequest,
    );
  };

  /** A child's tool call is waiting on the parent's own approver. */
  private readonly onPermissionRequest = (
    message: ISubagentWorkerPermissionRequestMessage,
  ): void => {
    const promise = this.answerPermissionRequest(message).finally(() => {
      this.pendingPermissionRequests.delete(message.requestId);
    });
    this.pendingPermissionRequests.set(message.requestId, promise);
  };

  /**
   * `askApprover` never rejects (it fails closed on its own), so this never rejects either — but the
   * guarantee is stated here, at the seam `Promise.all` in `settleAfterPendingPermissionRequests`
   * relies on, rather than only inside `askApprover` where a future change to it could quietly break.
   */
  private async answerPermissionRequest(
    message: ISubagentWorkerPermissionRequestMessage,
  ): Promise<void> {
    const { reason, result } = await this.askApprover(message);
    if (reason !== undefined) this.deniedToolCallCounts[reason] += 1;
    const { child } = this.options.runtime;
    if (!child.connected) return; // the child is already gone; nothing left to answer
    await sendWorkerMessage(child, {
      type: 'permission_response',
      requestId: message.requestId,
      result,
    }).catch(() => undefined); // allow-fallback: a dead channel means the child cannot hear the answer either way
  }

  /**
   * Fail-closed on every path, never rejecting:
   * - no approver attached ⇒ `no-approver`, exactly as the enforcer itself fails with none;
   * - the approver answers `false` because THIS job's own signal fired (cancelled, or settled while
   *   this request was still parked) ⇒ `cancelled` — a denial the abort forced is not the same fact
   *   as a person's own decision, and must never be counted as one;
   *   otherwise `false` ⇒ `denied-by-person`;
   * - the approver THROWS or REJECTS ⇒ `approver-error`, denied rather than left to hang the child.
   */
  private async askApprover(message: ISubagentWorkerPermissionRequestMessage): Promise<{
    reason?: TBackgroundTaskPermissionDenialReason;
    result: TSubagentWorkerPermissionResult;
  }> {
    const approver = this.options.permissionApprover;
    if (approver === undefined) return { reason: 'no-approver', result: false };
    try {
      const result = await approver(
        message.toolName,
        message.toolArgs ?? {},
        this.options.permissionAbort.signal,
      );
      if (result !== false) return { result };
      return this.options.permissionAbort.signal.aborted
        ? { reason: 'cancelled', result: false }
        : { reason: 'denied-by-person', result: false };
    } catch {
      // allow-fallback: an approver that throws/rejects must still answer the child — deny it rather
      // than leave the call parked forever.
      return { reason: 'approver-error', result: false };
    }
  }

  private readonly onError = (error: Error): void => {
    this.stopAndRejectOnce(new BackgroundTaskError('crash', error.message));
  };

  private readonly onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (this.settled) return;
    const { child } = this.options.runtime;
    const judge = (): void =>
      this.rejectOnce(
        new BackgroundTaskError(
          'crash',
          formatEarlyExitMessage(code, signal, readChildStderrTail(child)),
        ),
      );
    // `'exit'` is not ordered against the child's pipes. A `result` the worker had already written and
    // flushed can still be unread in the IPC channel (a worker that sent its answer and exited cleanly
    // was settled as a crash, exit code 0, with the answer in the pipe), and so can the last of its
    // stderr, which says why it died. The channel dispatches every message it holds before it reports
    // `'disconnect'`, and stderr closes after its last chunk, so the verdict waits for both. The budget
    // only keeps one that never closes — a descendant can hold stderr open — from leaving the job
    // pending.
    const open = (): boolean => child.connected || child.stderr?.closed === false;
    if (!open()) {
      judge();
      return;
    }
    this.exitVerdict = () => {
      if (!open()) judge();
    };
    child.once('disconnect', this.exitVerdict);
    child.stderr?.once('close', this.exitVerdict);
    this.exitVerdictTimer = setTimeout(judge, EXIT_CLOSE_BUDGET_MS);
    this.exitVerdictTimer.unref?.();
  };

  private readonly resolveOnce = (result: ISubagentWorkerResultMessage): void => {
    if (this.settled) return;
    this.settled = true;
    void this.settleAfterPendingPermissionRequests(() => {
      const { runtime, resolveTranscriptPath } = this.options;
      this.resolve(
        toSubagentResult(runtime.job, result, resolveTranscriptPath, this.deniedToolCallCounts),
      );
    });
  };

  private readonly rejectOnce = (error: Error): void => {
    if (this.settled) return;
    this.settled = true;
    void this.settleAfterPendingPermissionRequests(() => this.reject(error));
  };

  /**
   * The job failed while its child may go on working: nobody would stop it, since a job that has its
   * result is not cancelled any more, and whoever waits for the job to be released would wait for it.
   */
  private readonly stopAndRejectOnce = (error: Error): void => {
    if (this.settled) return;
    // allow-fallback: a child that never started cannot be stopped, and needs no stop.
    void cancelChildProcess(this.options.runtime, error.message).catch(() => undefined);
    this.rejectOnce(error);
  };

  /**
   * The job failed before its child was sent `start` (the payload could not be built or sent): the
   * child would wait for it until the parent exits, so it is cancelled first and the job rejects once
   * it has exited. Settled at once, so the exit the cancel causes never reads as a crash.
   */
  private readonly cancelThenRejectOnce = (error: Error): void => {
    if (this.settled) return;
    const exited = cancelUnstartedChild(this.options.runtime);
    this.settled = true;
    void this.settleAfterPendingPermissionRequests(() => {
      void exited.then(() => this.reject(error));
    });
  };

  /**
   * Settlement means nobody is left to deliver an answer to, so a permission
   * ask still parked at this point must not outlive it — `permissionAbort.abort()` dismisses it on
   * every surface, the same path `cancel()` uses. Building the result WAITS for that dismissal to be
   * counted first: `deniedToolCallCounts` is updated inside `answerPermissionRequest`'s own
   * continuation, which runs asynchronously after the abort, not synchronously with it — reading the
   * counts before that continuation lands would under-count a request the abort itself just denied.
   */
  private async settleAfterPendingPermissionRequests(finish: () => void): Promise<void> {
    this.options.permissionAbort.abort();
    this.clearTimers();
    this.cleanup();
    await Promise.all(this.pendingPermissionRequests.values());
    finish();
  }

  private clearTimers(): void {
    if (this.timeoutTimer) clearTimeout(this.timeoutTimer);
    clearTimeout(this.handshakeTimer);
    clearTimeout(this.exitVerdictTimer);
  }

  private cleanup(): void {
    const { child } = this.options.runtime;
    child.off('message', this.onMessage);
    child.off('error', this.onError);
    child.off('exit', this.onExit);
    if (this.exitVerdict) {
      child.off('disconnect', this.exitVerdict);
      child.stderr?.off('close', this.exitVerdict);
    }
  }
}

export function createCancellationResult(taskId: string): ICancellationResult {
  let settled = false;
  let rejectFn: (error: Error) => void = () => {};
  const promise = new Promise<ISubagentJobResult>((_resolve, reject) => {
    rejectFn = reject;
  });
  return {
    promise,
    reject(reason?: string): void {
      if (settled) return;
      settled = true;
      rejectFn(new BackgroundTaskError('runner', reason ?? `Subagent job cancelled: ${taskId}`));
    },
  };
}

/**
 * Refuses a job whose `timeoutMs` no timer holds, so that it is not started only to be ended at once.
 * Zero is no limit, as it is for the idle and runtime limits of the same request.
 */
export function requireJobTimeLimit(job: ISubagentJobStart): void {
  const { timeoutMs } = job.request;
  if (timeoutMs !== undefined && timeoutMs !== 0) requireTimerLimit('timeoutMs', timeoutMs);
}

function createTimeoutTimer(
  runtime: IChildProcessRuntime,
  rejectOnce: (error: Error) => void,
): ReturnType<typeof setTimeout> | undefined {
  if (!runtime.job.request.timeoutMs) return undefined;
  return setTimeout(() => {
    void cancelChildProcess(runtime, 'Subagent worker timed out');
    rejectOnce(new BackgroundTaskError('timeout', 'Subagent worker timed out'));
  }, runtime.job.request.timeoutMs);
}

function toSubagentResult(
  job: ISubagentJobStart,
  result: ISubagentWorkerResultMessage,
  resolveTranscriptPath: (job: ISubagentJobStart) => string | undefined,
  deniedToolCallCounts: Record<TBackgroundTaskPermissionDenialReason, number>,
): ISubagentJobResult {
  const transcriptPath = resolveTranscriptPath(job);
  const deniedToolCalls = summarizeDeniedToolCalls(deniedToolCallCounts);
  const refused = result.recordSaveRefused === true;
  const metadata = {
    ...(transcriptPath ? { transcriptPath, logPath: transcriptPath } : {}),
    ...(refused ? { recordSaveRefused: true } : {}),
  };
  return {
    taskId: job.taskId,
    // The child's answer stands; that its record was not saved is said after it, in fixed words.
    output: refused
      ? `${result.output}\n\n${recordSaveRefusedNotice(job.request.resumeSessionId)}`
      : result.output,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    // Carry the subagent's forwarded token usage so the background-task
    // tracker can attribute it to this agent as a source in the parent log.
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.spendByModel ? { spendByModel: result.spendByModel } : {}),
    // Additive — a run that refused nothing carries no new field.
    ...(deniedToolCalls ? { deniedToolCalls } : {}),
  };
}

/** What a parent says of a fork job whose record save was refused. Fixed text and the id only. */
export function recordSaveRefusedNotice(sessionId: string | undefined): string {
  const subject = sessionId === undefined ? "This fork's session" : `Session ${sessionId}`;
  return (
    `[${subject} was changed on disk by something this subagent cannot verify, so its turns ` +
    'from then on were not saved to it.]'
  );
}

/** `undefined` when nothing was refused, so a task's result carries the field only when it matters. */
function summarizeDeniedToolCalls(
  counts: Record<TBackgroundTaskPermissionDenialReason, number>,
): IBackgroundTaskDeniedToolCalls | undefined {
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return total === 0 ? undefined : { total, byReason: { ...counts } };
}

function formatEarlyExitMessage(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderrTail: string,
): string {
  const detail =
    signal !== null ? `signal ${signal}` : `exit code ${code === null ? 'unknown' : code}`;
  // The exit code alone said nothing, so the previous occurrence of this defect had to be
  // diagnosed by hand. The child's own words are what make the next one self-reporting.
  const cause = stderrTail.length > 0 ? `: ${stderrTail}` : '';
  return `Subagent worker exited before result: ${detail}${cause}`;
}
