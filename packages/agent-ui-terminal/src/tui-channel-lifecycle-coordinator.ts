import { shutdownSessionBounded } from '@robota-sdk/agent-framework';

import type { TSessionEndReason } from '@robota-sdk/agent-core';
import type {
  ISessionToLeave,
  TSessionShutdownOutcome,
  TSessionShutdownTimer,
} from '@robota-sdk/agent-framework';

export interface ITuiChannelLifecycleOperations {
  start(): Promise<void>;
  stop(): Promise<void>;
  beginShutdown(): void;
  /** The session a teardown leaves; a channel whose session is not its own has nothing to shut down. */
  readonly session: ISessionToLeave;
}

/** Marks a startup failure whose rollback also failed, so retrying cannot duplicate live resources. */
export class TuiChannelStartRollbackError extends AggregateError {}

/** Owns channel lifecycle transitions and leaves the session once, without owning presentation state. */
export class TuiChannelLifecycleCoordinator {
  private started = false;
  private startPromise: Promise<void> | undefined;
  private teardownBegun = false;
  /** Set once the channel has stopped: what became of its session. */
  private stoppedWith: TSessionShutdownOutcome | undefined;
  private shuttingDown = false;
  private shutdownPromise: Promise<TSessionShutdownOutcome> | undefined;
  private stopPromise: Promise<TSessionShutdownOutcome> | undefined;

  constructor(
    private readonly operations: ITuiChannelLifecycleOperations,
    /** The clock the wait for the session's shutdown runs on; the system's when absent. */
    private readonly startTimer?: TSessionShutdownTimer,
  ) {}

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /** False before startup and immediately when teardown begins, even if teardown later fails. */
  get isActiveForPeerStatus(): boolean {
    return this.started && !this.teardownBegun && !this.shuttingDown;
  }

  async start(): Promise<void> {
    if (this.teardownBegun) {
      throw new Error('Cannot start a channel after teardown has begun.');
    }
    if (this.started) return;
    const pendingStart = (this.startPromise ??= this.operations.start());
    try {
      await pendingStart;
      this.started = true;
    } catch (error) {
      if (error instanceof TuiChannelStartRollbackError) this.teardownBegun = true;
      throw error;
    } finally {
      if (this.startPromise === pendingStart) this.startPromise = undefined;
    }
  }

  /** Resolves with what became of the session, also when an earlier `shutdown()` was what left it. */
  async stop(): Promise<TSessionShutdownOutcome> {
    this.teardownBegun = true;
    if (this.stoppedWith !== undefined) return this.stoppedWith;
    this.stopPromise ??= this.performStop();
    try {
      return await this.stopPromise;
    } catch (error) {
      // A failed teardown is retryable; claiming stopped here would strand owned resources.
      this.stopPromise = undefined;
      throw error;
    }
  }

  private async performStop(): Promise<TSessionShutdownOutcome> {
    const pendingStart = this.startPromise;
    let startError: Error | undefined;
    if (pendingStart !== undefined) {
      try {
        await pendingStart;
      } catch (cause) {
        startError = cause instanceof Error ? cause : new Error(String(cause));
      }
    }
    let stopError: Error | undefined;
    try {
      await this.operations.stop();
    } catch (error) {
      stopError = error instanceof Error ? error : new Error(String(error));
    }
    this.shutdownPromise ??= this.leaveSession('other', 'channel stopped');
    const end = await this.shutdownPromise;
    if (stopError !== undefined && startError !== undefined) {
      throw new AggregateError(
        [startError, stopError],
        'TUI channel start and teardown both failed.',
      );
    }
    if (stopError !== undefined) throw stopError;
    this.started = false;
    this.stoppedWith = end;
    if (startError !== undefined) throw startError;
    return end;
  }

  async shutdown(options?: { reason?: TSessionEndReason }): Promise<void> {
    this.teardownBegun = true;
    if (!this.shuttingDown) {
      this.shuttingDown = true;
      this.operations.beginShutdown();
    }
    const pendingStop = this.stopPromise;
    if (pendingStop !== undefined) {
      await pendingStop.catch(() => undefined); // allow-fallback: the stop caller owns teardown failure
      return;
    }
    this.shutdownPromise ??= this.performShutdown(options?.reason);
    await this.shutdownPromise;
  }

  private async performShutdown(
    reason: TSessionEndReason = 'prompt_input_exit',
  ): Promise<TSessionShutdownOutcome> {
    const pendingStart = this.startPromise;
    if (pendingStart !== undefined) {
      await pendingStart.catch(() => undefined); // allow-fallback: the start caller owns startup failure
    }
    return this.leaveSession(reason, 'CLI shutdown');
  }

  private leaveSession(
    reason: TSessionEndReason,
    message: string,
  ): Promise<TSessionShutdownOutcome> {
    return shutdownSessionBounded(this.operations.session, message, {
      reason,
      ...(this.startTimer !== undefined ? { startTimer: this.startTimer } : {}),
    });
  }
}
