/** Stops runs on the platform and takes them off it again, by its public API. */
import { PlatformError, type IPlatform } from '@robota-sdk/service-kit';

export interface IRunsDeleted {
  /** Gone now. */
  deleted: number;
  /** Still working: asked to stop, and deleted when they have. */
  stopping: number;
  /** One call does not take them all: ask again. */
  more: boolean;
}

/** Every call may be repeated. A platform that refuses or cannot be reached is a `PlatformError`. */
export interface IPlatformRuns {
  deleteRun(id: string): Promise<IRunsDeleted>;
  /** A run that ended, or that is not there, has stopped already. */
  cancelRun(id: string): Promise<void>;
  /** All runs of one person, by the id the platform knows them by. */
  deleteRunsOf(endUserId: string): Promise<IRunsDeleted>;
}

const CALL_TIMEOUT_MS = 15_000;

function isDeleted(value: unknown): value is IRunsDeleted {
  const { deleted, stopping, more } = (value ?? {}) as Record<string, unknown>;
  return typeof deleted === 'number' && typeof stopping === 'number' && typeof more === 'boolean';
}

export function createPlatformRuns(options: {
  baseUrl: string;
  key: string;
  fetch?: typeof fetch;
}): IPlatformRuns {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function call(method: string, path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(new URL(path, options.baseUrl), {
        method,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: { authorization: `Bearer ${options.key}` },
      });
    } catch {
      throw new PlatformError('network', 0, 'The platform could not be reached');
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) return body;
    const code = (body as { error?: { code?: string } } | undefined)?.error?.code ?? 'internal';
    throw new PlatformError(code, response.status, `The platform answered ${response.status}`);
  }

  async function remove(path: string): Promise<IRunsDeleted> {
    const body = await call('DELETE', path);
    if (isDeleted(body)) return body;
    throw new PlatformError('internal', 200, 'The platform did not say what it deleted');
  }

  const runPath = (id: string) => `/v1/runs/${encodeURIComponent(id)}`;
  return {
    deleteRun: (id) => remove(runPath(id)),
    deleteRunsOf: (endUserId) => remove(`/v1/end-users/${encodeURIComponent(endUserId)}/runs`),
    async cancelRun(id) {
      try {
        await call('POST', `${runPath(id)}/cancel`);
      } catch (error) {
        if (!(error instanceof PlatformError && error.status === 404)) throw error;
      }
    },
  };
}

/** So many calls for one person, each for a few hundred runs; what is left then waits for the next try. */
const MOST_CALLS = 50;

/** Whether the platform holds no run of the person any more. False: some are still ending, ask again. */
export async function deleteAllRunsOf(runs: IPlatformRuns, endUserId: string): Promise<boolean> {
  for (let call = 0; call < MOST_CALLS; call += 1) {
    const { stopping, more } = await runs.deleteRunsOf(endUserId);
    if (!more) return stopping === 0;
  }
  return false;
}

/**
 * These calls on the platform a person's object is given. The host brings them along with the kit's client;
 * the port names only the client.
 */
export function runsOn(platform: IPlatform): IPlatformRuns {
  return platform as IPlatform & IPlatformRuns;
}
