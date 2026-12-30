/**
 * Stop a provider stream even when its next frame is pending. By default a macrotask
 * between frames lets user input interrupt a buffered stream. Direct parsers that rely
 * on the transport for pacing can keep its schedule.
 */
export async function* abortableStream<T>(
  source: AsyncIterable<T>,
  signal?: AbortSignal,
  schedule: 'macrotask' | 'direct' = 'macrotask',
): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  let exhausted = false;
  let pendingRead = false;
  try {
    while (!signal?.aborted) {
      const item = await nextOrAbort(iterator, signal);
      if (item === undefined) {
        pendingRead = true;
        break;
      }
      if (item.done) {
        exhausted = true;
        break;
      }
      if (schedule === 'macrotask' && !signal?.aborted) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (signal?.aborted) break;
      yield item.value;
    }
  } finally {
    if (!exhausted) {
      const closing = iterator.return?.();
      // Async generators queue return() behind next(). Waiting here would undo the abort.
      if (pendingRead) void closing?.catch(() => undefined);
      else await closing;
    }
  }
}

/** An undefined result means cancellation won the race. A frame's value may itself be undefined. */
async function nextOrAbort<T>(
  iterator: AsyncIterator<T>,
  signal?: AbortSignal,
): Promise<IteratorResult<T> | undefined> {
  if (!signal) return iterator.next();
  let onAbort!: () => void;
  const aborted = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([iterator.next(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
