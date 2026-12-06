import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';

import type { z } from 'zod';

import {
  CONTRACT_VERSION,
  KEY_ID_PATTERN,
  MAX_INPUT_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_OUTPUT_TOKENS,
  PROJECT_ID_PATTERN,
  RUN_ID_PATTERN,
  TERMINAL_RUN_STATUSES,
  createProjectBodySchema,
  createRunBodySchema,
  issueKeyBodySchema,
  updateLimitsBodySchema,
  type ICapabilities,
} from '../contracts/index.js';
import type { IRunExecutor } from '../execution/types.js';
import { PlatformError } from '../platform/errors.js';
import { secretsEqual } from '../platform/ids.js';
import type { Platform } from '../platform/platform.js';
import { toProjectView, toRunView } from '../platform/platform.js';
import type { IRunDispatcher, RunWorker } from '../worker/worker.js';
import { bearer, readJson, sendError, sendFailure, sendJson } from './http.js';

export interface IApiDeps {
  platform: Platform;
  executor: IRunExecutor;
  dispatcher: IRunDispatcher;
  /** Present when the worker runs in this process, so a cancel can stop it directly. */
  worker?: RunWorker;
  operatorToken: string;
  consoleDir?: string;
  /** Minimum time between recovery sweeps triggered by traffic. */
  sweepEveryMs?: number;
}

const CONSOLE_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/console': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/console/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/console/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const WAIT_MAX_SECONDS = 25;

export function createApiHandler(deps: IApiDeps) {
  const sweepEveryMs = deps.sweepEveryMs ?? 30_000;
  let lastSweep = 0;

  const operator = (req: IncomingMessage): void => {
    const token = bearer(req);
    if (!token || !secretsEqual(token, deps.operatorToken)) {
      throw new PlatformError('unauthenticated', 'Operator credential required');
    }
  };

  const project = async (req: IncomingMessage) => {
    const secret = bearer(req);
    if (!secret) throw new PlatformError('unauthenticated', 'API key required');
    return (await deps.platform.authenticateKey(secret)).project;
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      await route(req, res);
    } catch (error) {
      sendFailure(res, error);
    }
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://server');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/healthz') return sendJson(res, 200, { ok: true });
    if (method === 'GET' && path === '/readyz') {
      await deps.platform.store.ping();
      return sendJson(res, 200, {
        ok: true,
        executor: deps.executor.kind,
        providerConfigured: deps.executor.isAvailable(),
      });
    }
    if (method === 'GET' && CONSOLE_FILES[path] && deps.consoleDir) {
      return serveConsole(res, deps.consoleDir, CONSOLE_FILES[path]);
    }
    if (method === 'GET' && path === '/v1/capabilities') {
      const capabilities: ICapabilities = {
        contract: CONTRACT_VERSION,
        ...deps.platform.capabilities(),
        maxInputChars: MAX_INPUT_CHARS,
        maxInstructionsChars: MAX_INSTRUCTIONS_CHARS,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      };
      return sendJson(res, 200, capabilities);
    }

    // Operator routes: project, key and limit management.
    if (path === '/v1/projects') {
      operator(req);
      if (method === 'GET')
        return sendJson(res, 200, { projects: await deps.platform.listProjects() });
      if (method === 'POST') {
        const body = parse(createProjectBodySchema, await readJson(req));
        return sendJson(res, 201, await deps.platform.createProject(body.name, body.limits));
      }
    }
    const projectMatch =
      /^\/v1\/projects\/([^/]+)(?:\/(limits|keys|usage|runs|suspend|resume)(?:\/([^/]+))?)?$/.exec(
        path,
      );
    if (projectMatch) {
      operator(req);
      const [, projectId, section, keyId] = projectMatch;
      if (!projectId || !PROJECT_ID_PATTERN.test(projectId)) {
        throw new PlatformError('not_found', 'Project not found');
      }
      return projectRoute(req, res, method, projectId, section, keyId);
    }

    // Project routes: authenticated by an API key, scoped to its project.
    if (method === 'GET' && path === '/v1/usage') {
      const owner = await project(req);
      return sendJson(res, 200, await deps.platform.usage(owner.id));
    }
    const runMatch = /^\/v1\/runs\/([^/]+)(?:\/(cancel))?$/.exec(path);
    if (runMatch) {
      const owner = await project(req);
      const runId = runMatch[1] ?? '';
      if (!RUN_ID_PATTERN.test(runId)) throw new PlatformError('invalid_request', 'Invalid run id');
      if (!runMatch[2] && method === 'PUT') {
        if (!deps.executor.isAvailable()) {
          throw new PlatformError(
            'provider_unavailable',
            'No provider is configured on this server',
          );
        }
        const body = parse(createRunBodySchema, await readJson(req));
        const { run, created } = await deps.platform.submitRun(owner, runId, body);
        if (created) deps.dispatcher.dispatch({ projectId: owner.id, runId });
        sweepIfDue();
        return sendJson(res, created ? 202 : 200, toRunView(run));
      }
      if (!runMatch[2] && method === 'GET') {
        sweepIfDue();
        const waitSeconds = Math.min(
          Number(url.searchParams.get('wait') ?? 0) || 0,
          WAIT_MAX_SECONDS,
        );
        return sendJson(res, 200, toRunView(await waitForRun(owner.id, runId, waitSeconds)));
      }
      if (runMatch[2] === 'cancel' && method === 'POST') {
        const run = await deps.platform.cancelRun(owner.id, runId);
        deps.worker?.abortLocal({ projectId: owner.id, runId });
        return sendJson(res, 200, toRunView(run));
      }
    }
    sendError(res, 'not_found', 'Unknown route');
  }

  async function projectRoute(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    projectId: string,
    section: string | undefined,
    keyId: string | undefined,
  ): Promise<void> {
    if (!section && method === 'GET') {
      return sendJson(res, 200, toProjectView(await deps.platform.getProject(projectId)));
    }
    if (section === 'limits' && method === 'PUT') {
      const limits = parse(updateLimitsBodySchema, await readJson(req));
      return sendJson(res, 200, await deps.platform.updateLimits(projectId, limits));
    }
    if (section === 'suspend' && method === 'POST') {
      return sendJson(res, 200, await deps.platform.setStatus(projectId, 'suspended'));
    }
    if (section === 'resume' && method === 'POST') {
      return sendJson(res, 200, await deps.platform.setStatus(projectId, 'active'));
    }
    if (section === 'keys' && !keyId) {
      if (method === 'GET')
        return sendJson(res, 200, { keys: await deps.platform.listKeys(projectId) });
      if (method === 'POST') {
        const body = parse(issueKeyBodySchema, await readJson(req));
        return sendJson(res, 201, await deps.platform.issueKey(projectId, body.label));
      }
    }
    if (section === 'keys' && keyId && method === 'DELETE') {
      if (!KEY_ID_PATTERN.test(keyId)) throw new PlatformError('not_found', 'Key not found');
      return sendJson(res, 200, await deps.platform.revokeKey(projectId, keyId));
    }
    if (section === 'usage' && method === 'GET') {
      return sendJson(res, 200, await deps.platform.usage(projectId));
    }
    if (section === 'runs' && method === 'GET') {
      return sendJson(res, 200, { runs: await deps.platform.listRuns(projectId, 25) });
    }
    sendError(res, 'not_found', 'Unknown route');
  }

  async function waitForRun(projectId: string, runId: string, seconds: number) {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
      const run = await deps.platform.getRun(projectId, runId);
      if (TERMINAL_RUN_STATUSES.includes(run.status) || Date.now() >= deadline) return run;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  function sweepIfDue(): void {
    const now = Date.now();
    if (now - lastSweep < sweepEveryMs) return;
    lastSweep = now;
    deps.dispatcher.sweep();
  }
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.join('.') || 'body';
    throw new PlatformError('invalid_request', `${where}: ${issue?.message ?? 'invalid'}`);
  }
  return result.data;
}

async function serveConsole(
  res: ServerResponse,
  dir: string,
  entry: { file: string; type: string },
): Promise<void> {
  try {
    const body = await readFile(join(dir, entry.file));
    res.writeHead(200, {
      'content-type': entry.type,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(body);
  } catch {
    sendError(res, 'not_found', 'The console is not part of this build');
  }
}
