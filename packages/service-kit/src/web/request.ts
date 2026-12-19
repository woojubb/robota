/** One request of a page to the API of its own service, and why one did not work. */
export class CallError extends Error {
  constructor(
    /** The code of the service's refusal, or `offline` when it was never answered. */
    readonly code: string,
    /** No answer to go by: the server may or may not have done what it was asked. */
    readonly lost = code === 'offline',
  ) {
    super(code);
    this.name = 'CallError';
  }
}

export const failureOf = (error: unknown): string =>
  error instanceof CallError ? error.code : 'unavailable';

export interface IAskOptions {
  body?: unknown;
  signal?: AbortSignal | undefined;
  headers?: Readonly<Record<string, string>>;
  /** Lets the request finish after the page is left. */
  keepalive?: boolean;
}

/** Below `/api`. Everything that goes wrong arrives as a `CallError`, except that the page gave it up. */
export async function ask<T>(method: string, path: string, options: IAskOptions = {}): Promise<T> {
  const { body, signal, headers, keepalive = false } = options;
  const changes = method !== 'GET';
  let response: Response;
  let parsed: unknown;
  try {
    response = await fetch(`/api${path}`, {
      method,
      keepalive,
      ...(signal ? { signal } : {}),
      headers: { ...headers, ...(changes ? { 'content-type': 'application/json' } : {}) },
      // Browsers send an empty body where there is none, and an empty body is no JSON.
      ...(changes ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new CallError('offline');
  }
  try {
    parsed = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    // An answer that broke off on its way says nothing about what it answered.
    if (response.ok) throw new CallError('offline');
    // A refusal without our shape came from something in between, not from the service.
  }
  if (response.ok) return parsed as T;
  const refusal = parsed as { error?: { code?: string } } | null | undefined;
  throw new CallError(refusal?.error?.code ?? 'unavailable', response.status >= 500);
}
