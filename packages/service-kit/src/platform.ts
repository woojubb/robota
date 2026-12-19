/**
 * The calls a service makes to the hosted Robota platform: its public HTTP API with a project key,
 * as any customer would, written with plain `fetch`.
 */

export type TRunStatus =
  'queued' | 'running' | 'requires_action' | 'succeeded' | 'failed' | 'cancelled';

export interface IToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface IPlatformRun {
  id: string;
  status: TRunStatus;
  /** `cut`: the answer reached its longest length and stops before its end. */
  result?: { output?: unknown; cut?: boolean };
  /** What the run did in order: `message` texts and `tool_call`s among them. */
  steps?: unknown;
  /** What the run used, as the platform measured it. */
  usage?: { units?: unknown };
  /** `reason` names the kind of failure, such as `agent.run/model-billing`: never the provider's own words. */
  error?: { code: string; reason?: string };
  action?: { id: string; request: { toolCalls?: IToolCall[] } };
}

export interface IPlatformUsage {
  dailyUnitLimit: number;
  capabilities: Record<string, { units: number; runs: number }>;
}

export interface IRunDeletion {
  deleted: number;
  stopping: number;
  more: boolean;
}

/** What the platform says of a limit that refused. */
export interface ILimitDetail {
  /** Which limit it was. */
  reason?: string;
  /** When a limit of the day starts over. Absent: there is room again as soon as runs end. */
  resetsAt?: string;
}

/** A refusal from the platform (`code` from its error body) or `network` when it could not be reached. */
export class PlatformError extends Error implements ILimitDetail {
  readonly reason?: string;
  readonly resetsAt?: string;

  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    { reason, resetsAt }: ILimitDetail = {},
  ) {
    super(message);
    this.name = 'PlatformError';
    if (reason !== undefined) this.reason = reason;
    if (resetsAt !== undefined) this.resetsAt = resetsAt;
  }
}

const detailOf = (error: Record<string, unknown> = {}): ILimitDetail => ({
  ...(typeof error['reason'] === 'string' ? { reason: error['reason'] } : {}),
  ...(typeof error['resetsAt'] === 'string' ? { resetsAt: error['resetsAt'] } : {}),
});

export interface IToolResult {
  toolCallId: string;
  output: string;
  isError?: boolean;
}

export interface IPlatform {
  /** Idempotent: the same id and body return the original run. */
  putRun(id: string, body: { capability: string; request: unknown }): Promise<IPlatformRun>;
  /** With `waitSeconds`, the platform holds the reply until the run changes or the wait ends. */
  getRun(id: string, waitSeconds: number): Promise<IPlatformRun>;
  answerRun(id: string, actionId: string, toolResults: IToolResult[]): Promise<IPlatformRun>;
  /** Idempotent: an active run is stopped and removed when its execution ends. */
  deleteRun(id: string): Promise<IRunDeletion>;
  usage(): Promise<IPlatformUsage>;
}

const CALL_TIMEOUT_MS = 15_000;

/** Both writes are safe to repeat (one run per id, one answer per action), so a blip is retried once. */
const RETRY_PAUSE_MS = 500;

function transient(error: unknown): boolean {
  return error instanceof PlatformError && (error.code === 'network' || error.status >= 500);
}

export function createPlatform(options: {
  baseUrl: string;
  key: string;
  fetch?: typeof fetch;
  pause?: (ms: number) => Promise<void>;
}): IPlatform {
  const pause = options.pause ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  async function repeatable<T>(attempt: () => Promise<T>): Promise<T> {
    try {
      return await attempt();
    } catch (error) {
      if (!transient(error)) throw error;
      await pause(RETRY_PAUSE_MS);
      return attempt();
    }
  }
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function call<T>(method: string, path: string, body?: unknown, extraMs = 0): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(new URL(path, options.baseUrl), {
        method,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS + extraMs),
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
        detailOf(error as Record<string, unknown> | undefined),
      );
    }
    return parsed as T;
  }

  const runPath = (id: string) => `/v1/runs/${encodeURIComponent(id)}`;
  return {
    putRun: (id, body) => repeatable(() => call('PUT', runPath(id), body)),
    getRun: (id, waitSeconds) =>
      call(
        'GET',
        waitSeconds > 0 ? `${runPath(id)}?wait=${waitSeconds}` : runPath(id),
        undefined,
        waitSeconds * 1000,
      ),
    answerRun: (id, actionId, toolResults) =>
      repeatable(() =>
        call('POST', `${runPath(id)}/answer`, { actionId, answer: { toolResults } }),
      ),
    deleteRun: (id) => repeatable(() => call('DELETE', runPath(id))),
    usage: () => call('GET', '/v1/usage'),
  };
}
