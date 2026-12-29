import { HttpDispatcher, type IRunDispatcher } from '@robota-sdk/agent-platform';

// Keep the original names and the entire original pool for shared and operator traffic.
// Every pool needs a second instance to keep accepting dispatches during a rolling update.
const SHARED = ['executor-0', 'executor-1'];
export const RESERVED = ['executor-2', 'executor-3'];
export const EXECUTORS = [...SHARED, ...RESERVED];

type TSend = (name: string, request: Request) => Promise<Response>;

/** A failure, cold start or platform rate limit can only fail over within the same pool. */
function sendWithin(names: string[], send: TSend): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const start = Math.floor(Math.random() * names.length);
    let last: Response | undefined;
    let failure: unknown;
    for (const name of [...names.slice(start), ...names.slice(0, start)]) {
      try {
        last = await send(name, request.clone());
        if (last.status < 500 && last.status !== 429) return last;
      } catch (error) {
        failure = error;
      }
    }
    if (last) return last;
    throw failure;
  };
}

export function executorPool(token: string, send: TSend): IRunDispatcher {
  const pool = (names: string[]) =>
    new HttpDispatcher('http://executor.internal/', token, sendWithin(names, send));
  const shared = pool(SHARED);
  const assigned = pool(RESERVED);
  return {
    dispatch: ({ reserved, projectId, runId }) =>
      (reserved ? assigned : shared).dispatch({ projectId, runId }),
  };
}
