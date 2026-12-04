import { createHmac } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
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

import { creationRequest, type CreationPlane } from './creation-routes.js';
import { canUsePublished, getProjectRecipe, projectPublisher } from './recipes.js';
import type { IAgentRelease } from '../releases.js';

const TTL_SECONDS = 300;
const MAX_BODY_BYTES = 2048;
type Plane = CreationPlane &
  Pick<
    ControlPlane,
    | 'ensureAccount'
    | 'show'
    | 'setRelease'
    | 'rollbackRelease'
    | 'sessionSigningKey'
    | 'projectAttestation'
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

async function readBody(
  req: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) badRequest();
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

export function createProjectServer(
  policyPath: string,
  plane: Plane,
  stateDir: string,
  catalog: IAgentRelease[],
) {
  const publish = projectPublisher(stateDir, catalog);
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const project = authenticate(await readProjects(policyPath), req.headers.authorization);
    if (!project) {
      json(res, 401, { error: 'unauthorized' });
      return;
    }
    const refreshProject = async () => {
      const fresh = authenticate(await readProjects(policyPath), req.headers.authorization);
      if (!fresh || fresh.id !== project.id)
        throw new HostError('refused', 'The project authorization changed');
      return fresh;
    };
    if (project.creationMode === 'operations') {
      await plane.protectCreationProjects([project.id], `project:${project.id}`, async () => {
        if ((await refreshProject()).creationMode !== 'operations')
          throw new HostError('refused', 'Project creation policy changed');
      });
    }
    const parts = (req.url ?? '').split('/');
    if (
      req.method === 'GET' &&
      parts.length === 4 &&
      parts[0] === '' &&
      parts[1] === 'v1' &&
      parts[2] === 'recipes'
    ) {
      checkFields(await readBody(req));
      json(res, 200, await getProjectRecipe(stateDir, project.id, parts[3], project.templates));
      return;
    }
    if (
      parts.length === 4 &&
      parts[0] === '' &&
      parts[1] === 'v1' &&
      parts[2] === 'recipes' &&
      req.method === 'PUT'
    ) {
      const body = await readBody(req, 70 * 1024);
      checkFields(body, 'template', 'recipe');
      if (typeof body.template !== 'string' || !project.templates.includes(body.template))
        throw new HostError('refused', 'Template outside project policy');
      json(res, 200, await publish(project.id, parts[3], body.template, body.recipe));
      return;
    }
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
    if (tail[0] === 'creation-operations' || tail[0] === 'creation-slot') {
      const result = await creationRequest({
        plane,
        project,
        refreshProject,
        stateDir,
        space,
        slot,
        tail,
        method: req.method,
        body,
      });
      const pending =
        'status' in result &&
        (result.status === 'executing' || result.status === 'recovery_required');
      json(res, pending ? 202 : 200, result);
      return;
    }
    const allowed = async (release: unknown): Promise<string> => {
      if (typeof release !== 'string') badRequest();
      if (
        !project.releases.includes(release) &&
        !(await canUsePublished(stateDir, release, project.id, project.templates))
      )
        throw new HostError('refused', 'Release is outside the project policy');
      return release;
    };
    if (!tail.length && req.method === 'PUT') {
      const requireKey = Object.hasOwn(body, 'requireStagedKey');
      checkFields(body, ...(requireKey ? ['release', 'requireStagedKey'] : ['release']));
      if (requireKey && body.requireStagedKey !== true) badRequest();
      const release = await allowed(body.release);
      if (
        requireKey &&
        catalog.some((entry) => entry.id === release && entry.contract !== 'basic-v1')
      )
        throw new HostError('refused', 'This release does not issue project credential receipts');
      const apiKey = await projectProviderKey(project, binding);
      if (requireKey && (project.keySource !== 'account' || !apiKey))
        throw new HostError('conflict', 'The requested project credential is not staged');
      const instance = await plane.ensureAccount(
        {
          id,
          release,
          projectId: project.id,
          projectBinding: binding,
          maxProjectAccounts: project.maxInstances,
          provider: project.provider,
          keySource: project.keySource,
          apiKey,
        },
        actor,
        async () => {
          const current = await refreshProject();
          if (current.creationMode === 'operations')
            throw new HostError('conflict', 'This project requires creation operations');
          if (
            !isDeepStrictEqual(project, current) ||
            (!current.releases.includes(release) &&
              !(await canUsePublished(stateDir, release, current.id, current.templates))) ||
            (await projectProviderKey(current, binding)) !== apiKey
          )
            throw new HostError('conflict', 'The project configuration changed during creation');
        },
      );
      if (requireKey && !instance.confirmedCredential)
        throw new HostError('conflict', 'No credential receipt for this release');
      json(res, 200, {
        ...publicView(instance),
        ...(requireKey && { confirmedCredential: instance.confirmedCredential }),
      });
      return;
    }
    const view = await plane.show(id, actor);
    if (view.projectBinding !== binding || !view.release) missing();
    if (tail.length === 1 && tail[0] === 'attestation' && req.method === 'GET') {
      checkFields(body);
      await allowed(view.release.id);
      json(res, 200, await plane.projectAttestation(id, binding, actor, view.release.revision));
      return;
    }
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
        await allowed(view.release.previous);
      const result = rollback
        ? await plane.rollbackRelease(id, body.expectedRevision, actor, binding)
        : await plane.setRelease(
            id,
            await allowed(body.release),
            body.expectedRevision,
            actor,
            binding,
          );
      json(res, 200, publicView(result));
      return;
    }
    if (tail.length === 3 && tail[2] === 'ticket' && req.method === 'POST') {
      await allowed(view.release.id);
      const [kind, subject] = tail;
      const session = kind === 'sessions' && PROVIDER_REVISION.test(subject);
      const grant = kind === 'connectors' && /^[a-z][a-z0-9-]{0,30}$/u.test(subject);
      if (!session && !grant) missing();
      let ticketKind = 's1',
        scope = subject;
      if (session) checkFields(body);
      else if (body.method === 'GET') {
        checkFields(body, 'method');
        ticketKind = 'gr1';
      } else {
        const put = body.method === 'PUT';
        if (!put && body.method !== 'DELETE') badRequest();
        checkFields(
          body,
          ...(put ? ['method', 'expectedRevision', 'bodySha256'] : ['method', 'expectedRevision']),
        );
        const revision = body.expectedRevision;
        if (
          typeof revision !== 'string' ||
          (revision !== 'initial' && !PROVIDER_REVISION.test(revision))
        )
          badRequest();
        scope = subject + '~' + revision;
        ticketKind = put ? 'gw1' : 'gd1';
        if (put) {
          if (typeof body.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(body.bodySha256))
            badRequest();
          scope += '~' + body.bodySha256;
        }
      }
      const { key, url } = await plane.sessionSigningKey(id, binding, actor, view.release.revision);
      const expiry = Math.floor(Date.now() / 1000) + TTL_SECONDS;
      const prefix = `${ticketKind}.${scope}.${expiry}`;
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
  catalog: IAgentRelease[],
): Promise<() => Promise<void>> {
  await readProjects(policyPath);
  const dir = join(stateDir, 'projects');
  const socket = join(dir, 'projects.sock');
  if (Buffer.byteLength(socket) > 100)
    throw new HostError('config-invalid', 'Project socket path is too long');
  const { server, finishRequests } = createProjectServer(policyPath, plane, stateDir, catalog);
  const bound = await bindAdminSocket(server, { dir, socket });
  return async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await finishRequests();
    await bound.release();
  };
}
