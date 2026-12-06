import type { RunWorker } from '../../application/run-worker.js';
import { PROJECT_ID_PATTERN, RUN_ID_PATTERN } from '../../contracts/index.js';
import { EXECUTOR_DISPATCH_PATH } from '../../contracts/internal.js';
import type { IRunRef } from '../../domain/records.js';
import { secretsEqual } from '../../kernel/ids.js';
import { json } from './http.js';

/** The executor host's entrypoint: only the internal token opens it, and it exposes no project data. */
export function createExecutorEndpoint(deps: { worker: RunWorker; internalToken: string }) {
  if (deps.internalToken.length < 16)
    throw new Error('The executor endpoint needs a token of at least 16 characters');
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/healthz') return json(200, { ok: true });
    const presented = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!(await secretsEqual(presented, deps.internalToken))) {
      return json(401, { error: { code: 'unauthenticated', message: 'Invalid token' } });
    }
    if (req.method === 'POST' && url.pathname === EXECUTOR_DISPATCH_PATH) {
      const ref = parseRef(await req.text());
      if (!ref)
        return json(400, { error: { code: 'invalid_request', message: 'Bad run reference' } });
      await deps.worker.runOnce(ref);
      return json(200, { ok: true });
    }
    return json(404, { error: { code: 'not_found', message: 'Unknown route' } });
  };
}

function parseRef(text: string): IRunRef | undefined {
  try {
    const value = JSON.parse(text.slice(0, 4096)) as { projectId?: unknown; runId?: unknown };
    if (
      typeof value.projectId === 'string' &&
      typeof value.runId === 'string' &&
      PROJECT_ID_PATTERN.test(value.projectId) &&
      RUN_ID_PATTERN.test(value.runId)
    ) {
      return { projectId: value.projectId, runId: value.runId };
    }
  } catch {
    // fall through
  }
  return undefined;
}
