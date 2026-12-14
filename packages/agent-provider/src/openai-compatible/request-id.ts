import type { TUniversalMessage } from '@robota-sdk/agent-core';

/** The subset of the OpenAI SDK's `APIPromise` this module depends on. */
interface IWithResponseCapable<T> {
  withResponse?: () => Promise<{
    data: T;
    request_id?: string | null;
    response?: { url: string; redirected?: boolean };
  }>;
}

/**
 * Await an OpenAI-compatible `create()` call, reading the server's own request ID off
 * `.withResponse()` when the client exposes it. DeepSeek, Qwen, and Gemma all run on the `openai`
 * SDK, so their Chat Completions (and Qwen's Responses) calls return the same `APIPromise`. A test
 * double or older client that resolves to a plain value has no `withResponse`, so this falls back
 * to the awaited value with no ID and no response URL — never a fabricated one, and so never a call
 * whose charge can be read.
 */
export async function awaitWithProviderRequestId<T>(
  call: PromiseLike<T> & IWithResponseCapable<T>,
): Promise<{
  data: T;
  providerRequestId?: string;
  responseUrl?: string;
  responseRedirected?: boolean;
}> {
  if (typeof call.withResponse === 'function') {
    const { data, request_id, response } = await call.withResponse();
    return {
      data,
      ...(response?.url && { responseUrl: response.url }),
      ...(response?.redirected && { responseRedirected: true }),
      ...(typeof request_id === 'string' && request_id.length > 0 && { providerRequestId: request_id }),
    };
  }
  return { data: await call };
}

/** The non-stream response shape the SDK attaches its own request ID to directly. */
export function readOpenAICompatibleRequestId(response: unknown): string | undefined {
  const id = (response as { _request_id?: string | null } | null | undefined)?._request_id;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/** Merge a provider-returned request ID into a message's metadata; a no-op when there isn't one. */
export function withProviderRequestId<T extends TUniversalMessage>(
  message: T,
  providerRequestId: string | undefined,
): T {
  if (providerRequestId === undefined) return message;
  return { ...message, metadata: { ...message.metadata, providerRequestId } };
}
