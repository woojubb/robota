import type { IncomingMessage, ServerResponse } from 'node:http';

import { PROJECT_ID_PATTERN, RUN_ID_PATTERN } from '../contracts/index.js';
import { secretsEqual } from '../platform/ids.js';
import type { IRunDispatcher, RunWorker } from './worker.js';

export interface IWorkerHandlerDeps {
  worker: RunWorker;
  dispatcher: IRunDispatcher;
  internalToken: string;
}

/** The worker entrypoint: only the internal token opens it, and it exposes no project data. */
export function createWorkerHandler(deps: IWorkerHandlerDeps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://worker');
    if (req.method === 'GET' && url.pathname === '/healthz') return reply(res, 200, { ok: true });
    const presented = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!secretsEqual(presented, deps.internalToken)) {
      return reply(res, 401, { error: { code: 'unauthenticated', message: 'Invalid token' } });
    }
    if (req.method === 'POST' && url.pathname === '/internal/runs/dispatch') {
      const body = await readBody(req);
      const ref = parseRef(body);
      if (!ref)
        return reply(res, 400, {
          error: { code: 'invalid_request', message: 'Bad run reference' },
        });
      await deps.worker.runOnce(ref);
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/internal/recover') {
      return reply(res, 200, await deps.worker.recover(deps.dispatcher));
    }
    return reply(res, 404, { error: { code: 'not_found', message: 'Unknown route' } });
  };
}

function parseRef(text: string): { projectId: string; runId: string } | undefined {
  try {
    const value = JSON.parse(text) as { projectId?: unknown; runId?: unknown };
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

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 4096) return '';
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
