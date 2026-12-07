import type { TDefer, TReportError } from '../../application/ports.js';
import type { RunWorker } from '../../application/run-worker.js';
import { ID_PATTERN, RUN_ID_PATTERN } from '../../contracts/index.js';
import { EXECUTOR_DISPATCH_PATH } from '../../contracts/internal.js';
import type { IRunRef } from '../../domain/records.js';
import { secretsEqual } from '../../kernel/ids.js';
import { json } from './http.js';

export interface IExecutorEndpointOptions {
  worker: RunWorker;
  /** Tokens (several, for rotation) a dispatcher presents. */
  tokens: readonly string[];
  /**
   * `accepted` (default) answers 202 at once and keeps executing; `settled` holds the response until the
   * run finished, for runtimes that keep an executor alive only while a request is open.
   */
  respond?: 'accepted' | 'settled';
  defer?: TDefer;
  report?: TReportError;
}

export interface IExecutorEndpoint {
  fetch(req: Request): Promise<Response>;
  /**
   * Stop taking runs and resolve once every segment already taken has settled. A dispatch that arrives
   * meanwhile is refused with 503 before it claims anything, so its run stays queued for another
   * executor. Call it when the host is asked to stop, and keep serving until it resolves.
   */
  drain(): Promise<void>;
}

/** The executor host's entrypoint: only a dispatcher's token opens it, and it exposes no project data. */
export function createExecutorEndpoint(options: IExecutorEndpointOptions): IExecutorEndpoint {
  if (options.tokens.length === 0 || options.tokens.some((token) => token.length < 16)) {
    throw new Error('Executor tokens must be given and at least 16 characters long');
  }
  const inFlight = new Set<Promise<void>>();
  let draining = false;
  const fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/healthz')
      return draining ? json(503, { ok: false, draining: true }) : json(200, { ok: true });
    const presented = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
    let allowed = false;
    for (const token of options.tokens) if (await secretsEqual(presented, token)) allowed = true;
    if (!allowed)
      return json(401, { error: { code: 'unauthenticated', message: 'Invalid token' } });
    if (req.method !== 'POST' || url.pathname !== EXECUTOR_DISPATCH_PATH) {
      return json(404, { error: { code: 'not_found', message: 'Unknown route' } });
    }
    const ref = parseRef(await req.text());
    if (!ref)
      return json(400, { error: { code: 'invalid_request', message: 'Bad run reference' } });
    // Checked after reading the body and before claiming, with nothing awaited in between, so a run is
    // either counted below or refused here.
    if (draining)
      return json(503, { error: { code: 'unavailable', message: 'This executor is stopping' } });
    const run: Promise<void> = options.worker
      .runOnce(ref)
      .catch((error: unknown) => options.report?.(error, 'run'))
      .finally(() => inFlight.delete(run));
    inFlight.add(run);
    if (options.respond === 'settled') {
      await run;
      return json(200, { ok: true });
    }
    options.defer?.(run);
    return json(202, { accepted: true });
  };
  return {
    fetch,
    async drain() {
      draining = true;
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
  };
}

function parseRef(text: string): IRunRef | undefined {
  try {
    const value = JSON.parse(text.slice(0, 4096)) as { projectId?: unknown; runId?: unknown };
    if (
      typeof value.projectId === 'string' &&
      typeof value.runId === 'string' &&
      ID_PATTERN.test(value.projectId) &&
      RUN_ID_PATTERN.test(value.runId)
    ) {
      return { projectId: value.projectId, runId: value.runId };
    }
  } catch {
    // fall through
  }
  return undefined;
}
