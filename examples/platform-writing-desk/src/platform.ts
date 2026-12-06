/**
 * The four calls this site makes to the Robota platform, written against its public HTTP contract with
 * plain `fetch`: a project key in the `authorization` header and JSON bodies. Nothing else is needed to build
 * on the platform, which is the point of this example.
 */

export type TRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface IPlatformRun {
  id: string;
  status: TRunStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: { output?: unknown };
  /** Why a settled run did not succeed: `failed`, `unavailable` or `interrupted`. */
  error?: { code: string; message: string; reason?: string };
  usage?: { units: number; status: 'reported' | 'unknown' };
}

export interface IPlatformUsage {
  day: string;
  dailyUnitLimit: number;
  capabilities: Record<string, { units: number; runs: number }>;
}

/** A refusal from the platform (`code` from its error body) or `network` when it could not be reached. */
export class PlatformError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PlatformError';
  }
}

export interface IPlatform {
  /** Idempotent: the same id and body return the original run instead of starting another. */
  putRun(id: string, body: { capability: string; request: unknown }): Promise<IPlatformRun>;
  /** With `waitSeconds`, the platform holds the reply until the run settles or the wait ends. */
  getRun(id: string, waitSeconds: number): Promise<IPlatformRun>;
  cancelRun(id: string): Promise<IPlatformRun>;
  usage(): Promise<IPlatformUsage>;
}

export function createPlatform(options: {
  baseUrl: string;
  key: string;
  fetch?: typeof fetch;
}): IPlatform {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(new URL(path, options.baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.key}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new PlatformError('network', 0, 'The platform could not be reached');
    }
    const parsed: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = (parsed as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new PlatformError(
        error?.code ?? 'internal',
        response.status,
        error?.message ?? `The platform answered ${response.status}`,
      );
    }
    return parsed as T;
  }

  const runPath = (id: string) => `/v1/runs/${encodeURIComponent(id)}`;
  return {
    putRun: (id, body) => call('PUT', runPath(id), body),
    getRun: (id, waitSeconds) =>
      call('GET', waitSeconds > 0 ? `${runPath(id)}?wait=${waitSeconds}` : runPath(id)),
    cancelRun: (id) => call('POST', `${runPath(id)}/cancel`),
    usage: () => call('GET', '/v1/usage'),
  };
}
