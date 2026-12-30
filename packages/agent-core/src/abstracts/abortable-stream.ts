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
  let failed = false;
  try {
    while (!signal?.aborted) {
      const item = await nextOrAbort(iterator, signal);
      if (item === undefined) break;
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
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!exhausted) {
      // A queued return can wait for a blocked read. Neither that wait nor a second
      // error from cleanup may replace the caller's cancellation or provider error.
      if (failed || signal?.aborted) void closeIterator(iterator).catch(() => undefined);
      else await closeIterator(iterator);
    }
  }
}

async function closeIterator<T>(iterator: AsyncIterator<T>): Promise<void> {
  await iterator.return?.();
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
