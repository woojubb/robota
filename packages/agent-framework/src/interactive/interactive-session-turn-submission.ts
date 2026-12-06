import { acceptSubmission } from './interactive-session-accept-submission.js';
import { MAX_PENDING_QUEUE_DEPTH } from './interactive-session-pending-queue.js';
import { SESSION_PAUSED_MESSAGE, createTurnPermit } from './session-activity.js';

import type {
  IQueuedInput,
  ITurnOptions,
  SessionExecutionController,
} from './interactive-session-execution-controller.js';
import type { ISessionActivity, ITurnPermit } from './session-activity.js';
import type { ISubmitOptions, ITurnHandle, TDriverId } from '@robota-sdk/agent-interface/session';

export interface INewTurnSubmissionDeps {
  readonly execCtrl: SessionExecutionController;
  readonly ensureInitialized: () => Promise<void>;
  readonly assertInputAllowed: () => void;
  readonly executeAcceptedTurn: (entry: IQueuedInput) => Promise<void>;
  readonly emitDropped: (driverId: TDriverId, maxDepth: number) => void;
  readonly isWakeStopped: (wakeTaskId: string) => boolean;
  /** Absent, the turn is not gated. */
  readonly sessionActivity?: ISessionActivity | undefined;
  /** See `ISubmitOptions.onAccepted`. */
  readonly onAccepted?: ((handle: ITurnHandle) => void) | undefined;
}

export class StoppedWakeSubmissionError extends Error {
  constructor(readonly wakeTaskId: string) {
    super(`Background wake ${wakeTaskId} was stopped before turn admission.`);
  }
}

/**
 * The PUBLIC submission fields, projected one by one.
 *
 * An allowlist, not a convenience. `submit` is reachable from untyped callers — a transport frame, a
 * JavaScript consumer — and a wholesale spread would carry whatever they sent into the internal turn
 * options, including `resumeTurnId`, which lets a caller name an EXISTING turn's identity instead of
 * being minted one. That option is not accepted for exactly that reason and a test pins it, so
 * every field here is one somebody decided a caller may set.
 */
export function publicTurnOptions(options: ISubmitOptions): ITurnOptions {
  return {
    ...(options.textAttachments !== undefined ? { textAttachments: options.textAttachments } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.driverId !== undefined ? { driverId: options.driverId } : {}),
    ...(options.turnSource !== undefined ? { turnSource: options.turnSource } : {}),
    // The product surface that accepted the turn, for usage counts only; it grants nothing.
    ...(options.surface !== undefined ? { surface: options.surface } : {}),
    // The reply route of a peer turn; refused on any turn that is not `'peer'`.
    ...(options.peer !== undefined ? { peer: options.peer } : {}),
  };
}

/** The permit a new turn holds, or a refusal when the host is closed to new work. */
function enterTurnPermit(activity: ISessionActivity | undefined): ITurnPermit | undefined {
  if (activity === undefined) return undefined;
  const leave = activity.enter();
  if (leave === undefined) throw new Error(SESSION_PAUSED_MESSAGE);
  return createTurnPermit(leave);
}

/**
 * Accept and either execute or queue one NEW turn. Queued resumption never re-enters this path.
 *
 * With a host admission the turn holds a permit from here until its execution has fully settled,
 * through any time it spends queued. A turn that never executes (refused, dropped, cancelled or
 * failed before it began) frees it when its handle settles; one that began frees it itself.
 */
export async function submitNewTurn(
  input: string,
  displayInput: string | undefined,
  rawInput: string | undefined,
  options: ITurnOptions,
  deps: INewTurnSubmissionDeps,
): Promise<ITurnHandle> {
  const permit = enterTurnPermit(deps.sessionActivity);
  // Reserve admission before initialization yields, so a direct call cannot overtake this turn.
  deps.execCtrl.executionClaim.beginSubmission();
  try {
    await deps.ensureInitialized();
    deps.assertInputAllowed();
    if (deps.execCtrl.shuttingDown) throw new Error('Interactive session is shutting down.');
    if (options.wakeTaskId !== undefined && deps.isWakeStopped(options.wakeTaskId)) {
      throw new StoppedWakeSubmissionError(options.wakeTaskId);
    }
    const { driverId, turnId, completed, resolvedOptions, queueBehindRunningTurn } =
      acceptSubmission(
        permit === undefined ? options : { ...options, activityPermit: permit },
        deps.execCtrl,
      );
    if (permit !== undefined) {
      const freeUnlessBegun = (): void => permit.releaseUnlessBegun();
      void completed.then(freeUnlessBegun, freeUnlessBegun);
    }
    // Before either branch: an idle submission returns only after its turn, and a caller that
    // answers on acceptance must not be held for the whole turn.
    try {
      deps.onAccepted?.({ turnId, completed });
    } catch (error) {
      // The turn is already registered; fail it so its handle settles like every accepted turn's.
      const failure = error instanceof Error ? error : new Error(String(error));
      deps.execCtrl.turns.fail(turnId, failure);
      throw failure;
    }
    if (options.signal?.aborted) {
      deps.execCtrl.turns.refuse(turnId, 'cancelled');
      return { turnId, completed };
    }
    // Active execution receives the same signal; this listener owns only queue removal.
    const cancelQueued = (): void => {
      deps.execCtrl.pending.cancel(turnId);
    };
    options.signal?.addEventListener('abort', cancelQueued, { once: true });
    const cleanup = (): void => options.signal?.removeEventListener('abort', cancelQueued);
    void completed.then(cleanup, cleanup);
    if (deps.execCtrl.executing) {
      const outcome = queueBehindRunningTurn({ input, displayInput, rawInput });
      if (outcome === 'dropped') deps.emitDropped(driverId, MAX_PENDING_QUEUE_DEPTH);
      return { turnId, completed };
    }
    await deps.executeAcceptedTurn({
      input,
      ...(displayInput !== undefined ? { displayInput } : {}),
      ...(rawInput !== undefined ? { rawInput } : {}),
      options: resolvedOptions,
      turnId,
    });
    return { turnId, completed };
  } catch (error) {
    permit?.releaseUnlessBegun();
    throw error;
  } finally {
    deps.execCtrl.executionClaim.endSubmission();
  }
}
