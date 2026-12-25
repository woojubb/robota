/** End a request that gets no answer in time: it fails with `tooLong`, and its signal aborts. */
export async function boundedRequest<T>(
  run: (signal: AbortSignal) => Promise<T>,
  tooLong: string,
  timeoutMs = 15_000,
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(tooLong));
          controller.abort();
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
