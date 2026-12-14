/** The subset of the Anthropic SDK's `APIPromise` this module depends on. */
interface IWithResponseCapable<T> {
  withResponse?: () => Promise<{ data: T; request_id?: string | null }>;
}

/**
 * Await an Anthropic `messages.create()` call, reading the server's own request ID off
 * `.withResponse()` when the client exposes it. A test double or older client that resolves to a
 * plain value has no `withResponse`, so this falls back to the awaited value with no ID: never
 * a fabricated one.
 */
export async function awaitWithRequestId<T>(
  call: PromiseLike<T> & IWithResponseCapable<T>,
): Promise<{ data: T; requestId?: string }> {
  if (typeof call.withResponse === 'function') {
    const { data, request_id } = await call.withResponse();
    return {
      data,
      ...(typeof request_id === 'string' && request_id.length > 0 && { requestId: request_id }),
    };
  }
  return { data: await call };
}
