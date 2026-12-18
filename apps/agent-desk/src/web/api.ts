import type { IErrorBody, ITurnView, TErrorCode } from '../shared/contract';

/** Why a request did not work: the server's code, or `offline` when it was never answered. */
export type TFailure = TErrorCode | 'offline';

export class ApiError extends Error {
  constructor(
    readonly code: TFailure,
    /** No answer to go by: the server may or may not have done what it was asked. */
    readonly lost = code === 'offline',
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export const failureOf = (error: unknown): TFailure =>
  error instanceof ApiError ? error.code : 'unavailable';

let signedOutListener: (() => void) | undefined;
/** Tells the page once the server no longer knows the person, whichever request found out. */
export function onSignedOut(listener: (() => void) | undefined): void {
  signedOutListener = listener;
}

interface ICallOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** Lets the request finish after the page is left. */
  keepalive?: boolean;
}

export async function call<T>(
  method: string,
  path: string,
  options: ICallOptions = {},
): Promise<T> {
  const { body, signal, keepalive } = options;
  let response: Response;
  let parsed: unknown;
  try {
    response = await fetch(`/api${path}`, {
      method,
      signal,
      keepalive,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('offline');
  }
  try {
    parsed = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    // An answer that broke off on its way says nothing about what it answered.
    if (response.ok) throw new ApiError('offline');
    // A refusal without our shape came from something in between, not from the service.
  }
  if (response.ok) return parsed as T;
  const code = (parsed as Partial<IErrorBody> | undefined)?.error?.code ?? 'unavailable';
  if (code === 'signed_out') signedOutListener?.();
  throw new ApiError(code, response.status >= 500);
}

/** How long the server may hold a read open while nothing changes. */
const TURN_WAIT_SECONDS = 20;

/** Where a conversation sends its messages: a published agent's visitors, or the owner trying it. */
export const visitorPath = (slug: string) => `/public/${encodeURIComponent(slug)}/messages`;
export const tryPath = (agentId: string) => `/agents/${encodeURIComponent(agentId)}/try`;

/** The three requests a conversation makes; the path decides who is talking to which agent. */
export function turnPort(sayPath: string) {
  const turn = (id: string) => `/turns/${encodeURIComponent(id)}`;
  return {
    say: (body: object, signal: AbortSignal) => call<ITurnView>('POST', sayPath, { body, signal }),
    read: (id: string, signal: AbortSignal) =>
      call<ITurnView>('GET', `${turn(id)}?wait=${TURN_WAIT_SECONDS}`, { signal }),
    decide: (id: string, body: object, signal: AbortSignal) =>
      call<ITurnView>('POST', `${turn(id)}/decision`, { body, signal }),
  };
}
