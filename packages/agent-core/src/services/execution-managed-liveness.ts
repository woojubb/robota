import { normalizeTimeoutMs } from './execution-provider-call';

/** The longest delay a timer holds; a larger one would fire at once. */
const MAX_TIMER_MS = 2_147_483_647;

export interface IManagedLiveness {
  /** The native run showed it is alive: the idle clock starts over unless a frame is in the host's hands. */
  touch(): void;
  /** A frame entered the host's hands: the idle clock stops until it leaves. The returned call ends the hold. */
  hold(): () => void;
  /** Resolves once the run was still pending `stopWithinMs` after the signal aborted. */
  readonly overran: Promise<void>;
  /** Stop every timer; the turn is over. */
  dispose(): void;
}

/**
 * The two clocks of a managed run. The idle clock is the configured provider timeout: it starts
 * with the run, starts over whenever the provider reports activity, a usage or a reasoning
 * delta, and stands still while a frame is in the host's hands, whose tool runs and approvals are
 * not the native run's silence. Its expiry reports through `onIdle`, whose abort of the signal
 * starts the stop clock. The stop clock is the provider's declared `stopWithinMs`: it starts when
 * the signal aborts for any reason, and a run still pending when it expires resolves `overran`.
 */
export function startManagedLiveness(input: {
  /** The configured idle bound in milliseconds; none when absent or not a positive number. */
  idleMs: number | undefined;
  stopWithinMs: number;
  /** The signal the provider was handed. */
  signal: AbortSignal;
  /** The run was silent for the whole idle bound. */
  onIdle(idleMs: number): void;
}): IManagedLiveness {
  const idleMs = normalizeTimeoutMs(input.idleMs);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let holds = 0;
  let over = false;
  let overrun: (() => void) | undefined;
  const overran = new Promise<void>((resolve) => {
    overrun = resolve;
  });

  const stopIdle = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const touch = (): void => {
    if (idleMs === undefined || over || holds > 0 || input.signal.aborted) return;
    stopIdle();
    idleTimer = setTimeout(
      () => {
        idleTimer = undefined;
        input.onIdle(idleMs);
      },
      Math.min(idleMs, MAX_TIMER_MS),
    );
  };
  const startStop = (): void => {
    stopIdle();
    if (stopTimer !== undefined) return;
    stopTimer = setTimeout(
      () => {
        over = true;
        overrun?.();
      },
      Math.min(Math.max(input.stopWithinMs, 0), MAX_TIMER_MS),
    );
  };

  if (input.signal.aborted) startStop();
  else input.signal.addEventListener('abort', startStop, { once: true });
  touch();

  return {
    touch,
    hold: () => {
      holds += 1;
      stopIdle();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        holds -= 1;
        touch();
      };
    },
    overran,
    dispose: () => {
      over = true;
      stopIdle();
      if (stopTimer !== undefined) clearTimeout(stopTimer);
      stopTimer = undefined;
      input.signal.removeEventListener('abort', startStop);
    },
  };
}
