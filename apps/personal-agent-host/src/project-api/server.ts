import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { PROVIDER_REVISION } from '../accounts/types.js';
import { HTTP_STATUS } from '../admin/protocol.js';
import { bindAdminSocket } from '../admin/socket.js';
import type { ControlPlane, IAccountView } from '../control-plane.js';
import { HostError } from '../errors.js';
import {
  authenticate,
  instanceBinding,
  NAME,
  projectProviderKey,
  readProjects,
} from './projects.js';

const TTL_SECONDS = 300;
const MAX_BODY_BYTES = 2048;
type Plane = Pick<
  ControlPlane,
  'ensureAccount' | 'show' | 'setRelease' | 'rollbackRelease' | 'sessionSigningKey'
>;

function publicView(view: IAccountView) {
  return {
    state: view.state,
    release: view.release?.id,
    revision: view.release?.revision,
    previous: view.release?.previous ?? null,
    contract: view.release?.contract,
    url: view.url,
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

function badRequest(): never {
  throw new HostError('bad-request', 'Invalid request');
}
function missing(): never {
  throw new HostError('not-found', 'Unknown instance or route');
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) badRequest();
    chunks.push(chunk);
  }
  if (size === 0) return {};
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    badRequest();
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    return badRequest();
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') badRequest();
  return value as Record<string, unknown>;
}

function checkFields(body: Record<string, unknown>, ...keys: string[]): void {
  if (Object.keys(body).length !== keys.length || !keys.every((k) => Object.hasOwn(body, k)))
    badRequest();
}

export function createProjectServer(policyPath: string, plane: Plane) {
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const project = authenticate(await readProjects(policyPath), req.headers.authorization);
    if (!project) {
      json(res, 401, { error: 'unauthorized' });
      return;
    }
    const parts = (req.url ?? '').split('/');
    const [empty, version, spaces, space, agents, slot, ...tail] = parts;
    if (
      empty !== '' ||
      version !== 'v1' ||
      spaces !== 'spaces' ||
      agents !== 'agents' ||
      !space ||
      !NAME.test(space) ||
      !slot ||
      !NAME.test(slot)
    )
      missing();
    const binding = instanceBinding(project.id, space, slot);
    const id = `p-${binding.slice(0, 28)}`;
    const actor = `project:${project.id}`;
    const body = await readBody(req);
    const allowed = (release: unknown): string => {
      if (typeof release !== 'string') badRequest();
      if (!project.releases.includes(release))
        throw new HostError('refused', 'Release is outside the project policy');
      return release;
    };
    if (!tail.length && req.method === 'PUT') {
      checkFields(body, 'release');
      const release = allowed(body.release);
      const instance = await plane.ensureAccount(
        {
          id,
          release,
          projectId: project.id,
          projectBinding: binding,
          maxProjectAccounts: project.maxInstances,
          provider: project.provider,
          keySource: project.keySource,
          apiKey: await projectProviderKey(project),
        },
        actor,
      );
      json(res, 200, publicView(instance));
      return;
    }
    const view = await plane.show(id, actor);
    if (view.projectBinding !== binding || !view.release) missing();
    if (tail.length === 0 && req.method === 'GET') {
      checkFields(body);
      json(res, 200, publicView(view));
      return;
    }
    if (
      tail.length === 1 &&
      ((tail[0] === 'release' && req.method === 'PUT') ||
        (tail[0] === 'rollback' && req.method === 'POST'))
    ) {
      const rollback = tail[0] === 'rollback';
      checkFields(body, ...(rollback ? ['expectedRevision'] : ['expectedRevision', 'release']));
      if (
        typeof body.expectedRevision !== 'string' ||
        !PROVIDER_REVISION.test(body.expectedRevision)
      )
        badRequest();
      if (rollback && body.expectedRevision === view.release.revision && view.release.previous)
        allowed(view.release.previous);
      const result = rollback
        ? await plane.rollbackRelease(id, body.expectedRevision, actor, binding)
        : await plane.setRelease(id, allowed(body.release), body.expectedRevision, actor, binding);
      json(res, 200, publicView(result));
      return;
    }
    if (tail.length === 3 && tail[2] === 'ticket' && req.method === 'POST') {
      checkFields(body);
      allowed(view.release.id);
      const [kind, subject] = tail;
      const session = kind === 'sessions' && PROVIDER_REVISION.test(subject);
      const grant = kind === 'connectors' && /^[a-z][a-z0-9-]{0,30}$/u.test(subject);
      if (!session && !grant) missing();
      const { key, url } = await plane.sessionSigningKey(id, binding, actor, view.release.revision);
      const expiry = Math.floor(Date.now() / 1000) + TTL_SECONDS;
      const prefix = `${session ? 's1' : 'g1'}.${subject}.${expiry}`;
      const token = `${prefix}.${createHmac('sha256', key).update(prefix).digest('base64url')}`;
      const target = new URL(`/v1/${kind}/${subject}${grant ? '/grant' : ''}`, url);
      json(res, 200, { url: target.href, token, expiresAt: new Date(expiry * 1000).toISOString() });
      return;
    }
    missing();
  }
  const pending = new Set<Promise<void>>();
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    const work = handle(req, res).catch((error: unknown) => {
      if (res.destroyed || res.headersSent) return;
      const code = error instanceof HostError ? error.code : 'config-invalid';
      json(res, HTTP_STATUS[code], { error: code });
    });
    pending.add(work);
    void work.finally(() => pending.delete(work));
  });
  return { server, finishRequests: () => Promise.allSettled(pending) };
}

export async function startProjectApi(
  policyPath: string,
  stateDir: string,
  plane: Plane,
): Promise<() => Promise<void>> {
  await readProjects(policyPath);
  const dir = join(stateDir, 'projects');
  const socket = join(dir, 'projects.sock');
  if (Buffer.byteLength(socket) > 100)
    throw new HostError('config-invalid', 'Project socket path is too long');
  const { server, finishRequests } = createProjectServer(policyPath, plane);
  const bound = await bindAdminSocket(server, { dir, socket });
  return async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await finishRequests();
    await bound.release();
  };
}
