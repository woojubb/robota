/** Until when a step waits for another process, as far as its caller decides that. */
export interface IStepDeadline {
  /**
   * The caller's own deadline, in place of the step's default. With a signal that never fires, only the
   * awaited action ends the wait.
   */
  readonly deadline?: AbortSignal | undefined;
  /**
   * The step undoes what the caller's operation started. That the time was up, or nearly, is often why
   * it is needed, so it has its default time whatever is left until the deadline, and until then if
   * that is longer.
   */
  readonly cleanup?: boolean | undefined;
}

export interface IStepLimit extends IStepDeadline {
  /** How long the step may take when the caller set no deadline, and at least when it cleans up. */
  readonly defaultMs: number;
}

export interface IWaitLimit extends IStepLimit {
  /** What the wait reports when its limit comes first. */
  readonly expired: string;
}

/** Calls `expired` once the time of a step is up. Returns the way to stop. */
export function watchLimit(
  { deadline, cleanup, defaultMs }: IStepLimit,
  expired: () => void,
): () => void {
  const hasDefault = deadline === undefined || cleanup === true;
  let running = Number(hasDefault) + Number(deadline !== undefined);
  const passed = (): void => {
    running -= 1;
    if (running === 0) expired();
  };
  const timer = hasDefault ? setTimeout(passed, defaultMs) : undefined;
  if (deadline?.aborted) passed();
  else deadline?.addEventListener('abort', passed, { once: true });
  return () => {
    clearTimeout(timer);
    deadline?.removeEventListener('abort', passed);
  };
}

/** Waits for `action` until its limit. The action itself is not cancelled, and its late end is ignored. */
export async function withinDeadline<T>(action: Promise<T>, limit: IWaitLimit): Promise<T> {
  let stop = (): void => undefined;
  const late = new Promise<never>((_resolve, reject) => {
    stop = watchLimit(limit, () => reject(new Error(limit.expired)));
  });
  try {
    return await Promise.race([action, late]);
  } finally {
    stop();
  }
}
