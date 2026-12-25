export type TExecutionClaimKind = 'prompt' | 'fork-skill' | 'foreground-command' | 'runtime-tool';

export interface IExecutionClaim {
  readonly id: symbol;
  readonly kind: TExecutionClaimKind;
}

/** Identity-bound owner for the interactive foreground execution lifecycle. */
export class InteractiveExecutionClaimOwner {
  private pendingSubmissions = 0;
  private activeClaim: IExecutionClaim | undefined;
  private released: Promise<void> = Promise.resolve();
  private announceRelease: (() => void) | undefined;

  constructor(private readonly whileHeldCleanup: ReadonlyArray<() => void>) {}

  get active(): boolean {
    return this.activeClaim !== undefined;
  }

  /**
   * Resolves once the turn that runs now has ended with all that finalizes it, and at once when none
   * runs. Only a turn is followed: a foreground command has no signal that stops it, and it may be
   * what waits here.
   */
  get turnEnded(): Promise<void> {
    return this.activeClaim?.kind === 'prompt' ? this.released : Promise.resolve();
  }

  /**
   * Reserve admission for a submission before initialization yields. A submission that arrives while
   * a direct runtime-tool call holds the claim is admitted like one that arrives during a turn: it
   * queues behind the call and starts when the call completes. A call parked on a permission prompt
   * can last a long time, and refusing input for that long would also lose agent wakeups.
   */
  beginSubmission(): void {
    this.pendingSubmissions += 1;
  }

  endSubmission(): void {
    this.pendingSubmissions -= 1;
  }

  acquire(kind: TExecutionClaimKind): IExecutionClaim {
    if (this.activeClaim !== undefined) {
      throw new Error('Another prompt or command is already running. Wait for it to finish.');
    }
    if (kind === 'runtime-tool' && this.pendingSubmissions > 0) {
      throw new Error('A submission is already being admitted. Wait for it to finish.');
    }
    const claim = { id: Symbol(kind), kind };
    this.activeClaim = claim;
    this.released = new Promise((resolve) => {
      this.announceRelease = resolve;
    });
    return claim;
  }

  complete(claim: IExecutionClaim, afterRelease: () => void): void {
    if (this.activeClaim !== claim) return;

    let cleanupError: unknown;
    for (const step of this.whileHeldCleanup) {
      try {
        step();
      } catch (error) {
        cleanupError ??= error;
      }
    }

    // Release and handoff are adjacent synchronous operations, so a public submission cannot
    // acquire ahead of the already queued head.
    this.activeClaim = undefined;
    this.announceRelease?.();
    afterRelease();
    if (cleanupError !== undefined) throw cleanupError;
  }
}
