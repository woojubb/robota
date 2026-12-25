/** The limit of a wait for another process: the caller's own deadline, or the step's default without one. */
export interface IWaitLimit {
  /** With a signal that never fires, only the awaited action ends the wait. */
  readonly deadline?: AbortSignal | undefined;
  /** How long the step may take when the caller set no deadline. */
  readonly defaultMs: number;
  /** What the wait reports when its limit comes first. */
  readonly expired: string;
}

/** Waits for `action` until its limit. The action itself is not cancelled, and its late end is ignored. */
export async function withinDeadline<T>(
  action: Promise<T>,
  { deadline, defaultMs, expired }: IWaitLimit,
): Promise<T> {
  let expire = (): void => undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    expire = () => reject(new Error(expired));
  });
  const timer = deadline === undefined ? setTimeout(expire, defaultMs) : undefined;
  if (deadline?.aborted) expire();
  else deadline?.addEventListener('abort', expire, { once: true });
  try {
    return await Promise.race([action, limit]);
  } finally {
    clearTimeout(timer);
    deadline?.removeEventListener('abort', expire);
  }
}

/**
 * The deadline of a step that undoes what the caller's operation started. A deadline that has passed is
 * often why the step is needed, and must not keep it from happening: the step then has its default time.
 */
export function deadlineOfCleanup(deadline: AbortSignal | undefined): AbortSignal | undefined {
  return deadline?.aborted ? undefined : deadline;
}
