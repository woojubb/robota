import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';

import { PROVIDER_REVISION } from '../accounts/types.js';
import type { AuditLog } from '../audit.js';
import type {
  ControlPlane,
  IChangeProviderInput,
  IPrepareProviderOperationInput,
} from '../control-plane.js';
import { errorMessage, HostError } from '../errors.js';
import { HTTP_STATUS, type IAdminErrorBody, MAX_BODY_BYTES, TAR_TYPE } from './protocol.js';

const ACTOR = 'operator';
const ROUTE_ID = /^[a-z0-9-]{1,63}$/u;
const ACTIONS = [
  'suspend',
  'resume',
  'access-code',
  'upgrade',
  'delete',
  'backup',
  'restore',
] as const;
type Action = (typeof ACTIONS)[number];

/** A request rejected before it became a command; the HTTP status says which kind. */
class RequestError extends HostError {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super('bad-request', message);
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Names a rejected field only when it is a plain word, so a body can never echo itself back. */
function plainName(name: string): string {
  return /^[A-Za-z0-9_]{1,40}$/u.test(name) ? `"${name}"` : 'a field';
}

function exact(
  body: Json,
  where: string,
  required: readonly string[],
  optional: readonly string[],
) {
  for (const name of Object.keys(body)) {
    if (!required.includes(name) && !optional.includes(name)) {
      throw new RequestError(`${where} has an unknown field: ${plainName(name)}`);
    }
  }
  for (const name of required) {
    if (!(name in body)) throw new RequestError(`${where} needs the field "${name}"`);
  }
}

function object(value: unknown, where: string): Json {
  if (!isObject(value)) throw new RequestError(`${where} must be a JSON object`);
  return value;
}

function text(body: Json, name: string): string {
  const value = body[name];
  if (typeof value !== 'string') throw new RequestError(`"${name}" must be a string`);
  return value;
}

async function readJson(req: IncomingMessage, allowed: boolean): Promise<Json | undefined> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_BODY_BYTES) throw new RequestError('The request body is too large', 413);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RequestError('The request body is too large', 413);
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  if (!allowed) throw new RequestError('This request takes no body');
  if (!/^application\/json(?:\s*;.*)?$/iu.test(req.headers['content-type'] ?? '')) {
    throw new RequestError('The request body must be application/json', 415);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    // The parser's own message quotes the text it choked on, which could be a model key.
    throw new RequestError('The request body is not valid JSON');
  }
  return object(parsed, 'The request body');
}

function addInput(body: Json, pathId?: string) {
  const required =
    pathId === undefined ? ['id', 'provider', 'keySource'] : ['provider', 'keySource'];
  exact(body, 'The account', required, ['backend', 'apiKey', 'limits']);
  const provider = object(body.provider, 'The provider');
  exact(provider, 'The provider', ['type'], ['model', 'baseUrl']);
  const limits = body.limits === undefined ? undefined : object(body.limits, 'The limits');
  if (limits) exact(limits, 'The limits', [], ['memoryMb', 'cpus', 'pids']);
  const id = pathId ?? text(body, 'id');
  if (id.length > 63) throw new RequestError('"id" is too long');
  return {
    id,
    ...(body.backend !== undefined ? { backend: text(body, 'backend') as 'container' | 'vm' } : {}),
    provider: provider as { type: string; model?: string; baseUrl?: string },
    keySource: text(body, 'keySource') as 'account' | 'operator' | 'none',
    ...(body.apiKey !== undefined ? { apiKey: text(body, 'apiKey') } : {}),
    ...(limits ? { limits: limits as { memoryMb?: number; cpus?: number; pids?: number } } : {}),
  };
}

function providerInput(body: Json): IChangeProviderInput {
  exact(body, 'The provider change', ['provider', 'expectedRevision'], ['apiKey', 'probeApiKey']);
  const provider = object(body['provider'], 'The provider');
  exact(provider, 'The provider', ['type', 'model'], ['baseUrl']);
  return {
    provider: {
      type: text(provider, 'type'),
      model: text(provider, 'model'),
      ...(provider['baseUrl'] !== undefined && { baseUrl: text(provider, 'baseUrl') }),
    },
    expectedRevision: body['expectedRevision'] === null ? null : text(body, 'expectedRevision'),
    ...(body['apiKey'] !== undefined && { apiKey: text(body, 'apiKey') }),
    ...(body['probeApiKey'] !== undefined && { probeApiKey: text(body, 'probeApiKey') }),
  };
}

function operationInput(body: Json): Omit<IPrepareProviderOperationInput, 'accountCreatedAt'> {
  return {
    model: text(body, 'model'),
    expectedRevision: body['expectedRevision'] === null ? null : text(body, 'expectedRevision'),
  };
}

interface IRoute {
  /** Whether the route reads a JSON body. */
  body: boolean;
  run(body: Json | undefined): Promise<unknown>;
  /** A route that streams bytes owns its request and response; the others answer with JSON. */
  raw?(req: IncomingMessage, res: ServerResponse, begin: () => void): Promise<void>;
  /** The query parameters the route reads; any other route refuses a query string. */
  query?: readonly string[];
}

function providerOperationRoute(
  plane: ControlPlane,
  method: string,
  accountId: string,
  path: readonly string[],
): IRoute {
  const [operationId, action] = path;
  if (
    operationId === undefined ||
    path.length > 2 ||
    (action !== undefined && action !== 'execute' && action !== 'cancel')
  ) {
    throw new RequestError('No such route', 404);
  }
  if (!PROVIDER_REVISION.test(operationId)) {
    throw new RequestError('The operation id must be a lowercase UUID v4');
  }
  if (action === undefined && method === 'GET') {
    return { body: false, run: () => plane.getProviderOperation(accountId, operationId, ACTOR) };
  }
  if (action === undefined && method === 'PUT') {
    return {
      body: true,
      run: (body) => {
        if (body === undefined)
          throw new RequestError('Preparing a model change needs a JSON body');
        exact(body, 'The model change', ['model', 'expectedRevision'], ['accountCreatedAt']);
        return plane.prepareProviderOperation(
          accountId,
          operationId,
          {
            ...operationInput(body),
            ...(body['accountCreatedAt'] !== undefined && {
              accountCreatedAt: text(body, 'accountCreatedAt'),
            }),
          },
          ACTOR,
        );
      },
    };
  }
  if (action === 'execute' && method === 'POST') {
    return {
      body: true,
      run: (body) => {
        const options = body ?? {};
        exact(options, 'The execution', [], ['probeApiKey']);
        return plane.executeProviderOperation(
          accountId,
          operationId,
          {
            ...(options['probeApiKey'] !== undefined && {
              probeApiKey: text(options, 'probeApiKey'),
            }),
          },
          ACTOR,
        );
      },
    };
  }
  if (action === 'cancel' && method === 'POST') {
    return {
      body: true,
      run: (body) => {
        if (body === undefined || Object.keys(body).length === 0) {
          return plane.cancelProviderOperation(accountId, operationId, undefined, ACTOR);
        }
        exact(body, 'The model change', ['model', 'expectedRevision', 'accountCreatedAt'], []);
        return plane.cancelProviderOperation(
          accountId,
          operationId,
          { ...operationInput(body), accountCreatedAt: text(body, 'accountCreatedAt') },
          ACTOR,
        );
      },
    };
  }
  throw new RequestError(`${method} is not allowed here`, 405);
}

function maintenanceOperationRoute(
  plane: ControlPlane,
  method: string,
  accountId: string,
  path: readonly string[],
): IRoute {
  const [operationId, action] = path;
  if (
    operationId === undefined ||
    path.length > 2 ||
    (action !== undefined && action !== 'cancel')
  ) {
    throw new RequestError('No such route', 404);
  }
  if (!PROVIDER_REVISION.test(operationId))
    throw new RequestError('The operation id must be a lowercase UUID v4');
  if (action === undefined && method === 'GET') {
    return { body: false, run: () => plane.getMaintenanceOperation(accountId, operationId, ACTOR) };
  }
  if ((action === undefined && method === 'PUT') || (action === 'cancel' && method === 'POST')) {
    return {
      body: true,
      run: (body) => {
        if (body === undefined) throw new RequestError('A maintenance binding is required');
        exact(
          body,
          'The maintenance binding',
          ['accountCreatedAt', 'expectedRevision', 'containerId', 'processGeneration'],
          [],
        );
        const binding = {
          accountCreatedAt: text(body, 'accountCreatedAt'),
          expectedRevision:
            body['expectedRevision'] === null ? null : text(body, 'expectedRevision'),
          containerId: text(body, 'containerId'),
          processGeneration: text(body, 'processGeneration'),
        };
        return action === 'cancel'
          ? plane.cancelMaintenanceOperation(accountId, operationId, binding, ACTOR)
          : plane.prepareMaintenanceOperation(accountId, operationId, binding, ACTOR);
      },
    };
  }
  throw new RequestError(`${method} is not allowed here`, 405);
}

/** Reads the one flag restore takes: `from-other-account=true`, nothing else. */
function restoreFlags(search: URLSearchParams): { fromOtherAccount: boolean } {
  let fromOtherAccount = false;
  for (const [name, value] of search) {
    if (name !== 'from-other-account' || value !== 'true') {
      throw new RequestError('The only query parameter restore takes is from-other-account=true');
    }
    fromOtherAccount = true;
  }
  return { fromOtherAccount };
}

function route(
  plane: ControlPlane,
  audit: AuditLog,
  method: string,
  path: string,
  search: URLSearchParams,
): IRoute {
  const parts = path.split('/').filter((part, index) => index > 0 || part !== '');
  if (parts[0] !== 'v1') throw new RequestError('No such route', 404);
  const [, collection, id, action, ...rest] = parts;
  if (collection === 'accounts' && action === 'provider-operations' && id !== undefined) {
    if (!ROUTE_ID.test(id)) throw new RequestError('The account id in the path is malformed');
    return providerOperationRoute(plane, method, id, rest);
  }
  if (collection === 'accounts' && action === 'maintenance-operations' && id !== undefined) {
    if (!ROUTE_ID.test(id)) throw new RequestError('The account id in the path is malformed');
    return maintenanceOperationRoute(plane, method, id, rest);
  }
  if (rest.length > 0) throw new RequestError('No such route', 404);
  const wrongMethod = (): never => {
    throw new RequestError(`${method} is not allowed here`, 405);
  };

  if (collection === 'status' && id === undefined) {
    if (method !== 'GET') wrongMethod();
    return { body: false, run: () => plane.status(ACTOR) };
  }
  if (collection === 'health' && id === undefined) {
    if (method !== 'GET') wrongMethod();
    return { body: false, run: () => plane.health(ACTOR) };
  }
  if (collection === 'upgrade' && id === undefined) {
    if (method !== 'POST') wrongMethod();
    return {
      body: true,
      run: (b) => {
        noParameters(b);
        return plane.upgrade({ all: true }, ACTOR);
      },
    };
  }
  if (collection !== 'accounts') throw new RequestError('No such route', 404);
  if (id === undefined) {
    if (method === 'GET') return { body: false, run: () => plane.list(ACTOR) };
    if (method === 'POST') {
      return {
        body: true,
        run: (body) => {
          if (!body) throw new RequestError('Adding an account needs a JSON body');
          return plane.add(addInput(body), ACTOR);
        },
      };
    }
    return wrongMethod();
  }
  if (!ROUTE_ID.test(id)) throw new RequestError('The account id in the path is malformed');
  if (action === undefined) {
    if (method === 'GET') return { body: false, run: () => plane.show(id, ACTOR) };
    if (method === 'PUT') {
      return {
        body: true,
        run: (body) => {
          if (!body) throw new RequestError('Provisioning an account needs a JSON body');
          return plane.ensureAccount(addInput(body, id), ACTOR);
        },
      };
    }
    return wrongMethod();
  }
  if (action === 'provider') {
    if (method !== 'PUT') return wrongMethod();
    return {
      body: true,
      run: (body) => {
        if (body === undefined) throw new RequestError('Changing the provider needs a JSON body');
        return plane.changeProvider(id, providerInput(body), ACTOR);
      },
    };
  }
  if (!ACTIONS.includes(action as Action)) throw new RequestError('No such route', 404);
  if (method !== 'POST') wrongMethod();
  switch (action as Action) {
    case 'suspend':
      return {
        body: true,
        run: (b) => {
          noParameters(b);
          return plane.suspend(id, ACTOR);
        },
      };
    case 'resume':
      return {
        body: true,
        run: (b) => {
          noParameters(b);
          return plane.resume(id, ACTOR);
        },
      };
    case 'access-code':
      return {
        body: true,
        run: async (b) => {
          noParameters(b);
          return { code: await plane.accessCode(id, ACTOR) };
        },
      };
    case 'upgrade':
      return {
        body: true,
        run: (b) => {
          noParameters(b);
          return plane.upgrade(id, ACTOR);
        },
      };
    case 'delete':
      return {
        body: true,
        run: async (body) => {
          if (!body) throw new RequestError('Deleting an account needs a JSON body');
          exact(body, 'The delete request', ['confirmation'], []);
          await plane.delete(id, text(body, 'confirmation'), ACTOR);
          return { deleted: id };
        },
      };
    case 'backup':
      return {
        body: false,
        run: () => Promise.reject(new RequestError('No such route', 404)),
        raw: async (req, res, begin) => {
          await readJson(req, false);
          begin();
          const handle = await plane.backup(id, ACTOR);
          try {
            // The length is known up front, so a client can tell a cut-off archive from a whole one.
            res.writeHead(200, {
              'content-type': TAR_TYPE,
              'content-length': handle.size,
              'cache-control': 'no-store',
              connection: 'close',
            });
            await pipeline(Readable.from(handle.stream()), res);
          } finally {
            await handle.release();
          }
        },
      };
    case 'restore':
      return {
        body: false,
        query: ['from-other-account'],
        run: () => Promise.reject(new RequestError('No such route', 404)),
        raw: async (req, res, begin) => {
          const options = restoreFlags(search);
          if (!/^application\/x-tar(?:\s*;.*)?$/iu.test(req.headers['content-type'] ?? '')) {
            throw new RequestError(`The request body must be ${TAR_TYPE}`, 415);
          }
          begin();
          let staged;
          try {
            staged = await plane.stageUpload(req);
          } catch (error) {
            // Refused before it became a command, so it is audited here.
            await audit
              .append({
                actor: ACTOR,
                command: 'restore',
                account: id,
                result: 'refused',
                reason: errorMessage(error),
              })
              .catch(() => undefined);
            throw error;
          }
          try {
            send(res, 200, { result: await plane.restore(id, staged, options, ACTOR) });
          } finally {
            await staged.remove();
          }
        },
      };
  }
}

/** Actions with no parameters accept an empty body or `{}`, nothing else. */
function noParameters(body: Json | undefined): void {
  if (body) exact(body, 'This request', [], []);
}

function send(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    connection: 'close',
  });
  res.end(text);
}

export interface IAdminServerDeps {
  plane: ControlPlane;
  audit: AuditLog;
}

export interface IAdminServer {
  readonly server: Server;
  /** Refuse new work without releasing the socket that owns the state directory. */
  drain(socketGraceMs: number): Promise<void>;
}

function sendUnavailable(res: ServerResponse): void {
  const payload: IAdminErrorBody = {
    error: { code: 'busy', message: 'The control plane is unavailable' },
  };
  send(res, 503, payload);
}

/**
 * The admin surface: HTTP with JSON bodies, listening on a Unix socket only (the caller binds it).
 * Every request that becomes a command is audited by the control plane; one that is rejected
 * before it becomes one is audited here, without the body.
 */
export function createAdminServer(ready: Promise<IAdminServerDeps | undefined>): IAdminServer {
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const deps = await ready;
    if (res.destroyed) return;
    if (!deps) {
      sendUnavailable(res);
      return;
    }
    const { plane, audit } = deps;
    let reached = false;
    try {
      const url = new URL(req.url ?? '/', 'http://admin.invalid');
      const method = req.method ?? 'GET';
      const target = route(plane, audit, method, url.pathname, url.searchParams);
      if (url.search !== '' && target.query === undefined) {
        throw new RequestError('Query strings are not accepted');
      }
      if (target.raw) {
        // The route says when the request has become a command; a refusal before that is audited here.
        await target.raw(req, res, () => {
          reached = true;
        });
        return;
      }
      const body = await readJson(req, target.body);
      reached = true;
      send(res, 200, { result: await target.run(body) });
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof RequestError && !reached) {
        await audit
          .append({
            actor: ACTOR,
            command: 'request',
            account: null,
            result: 'refused',
            reason: error.message,
          })
          .catch(() => undefined);
      }
      const failure =
        error instanceof HostError ? error : new HostError('runtime-failed', 'Internal error');
      const status = error instanceof RequestError ? error.status : HTTP_STATUS[failure.code];
      const payload: IAdminErrorBody = { error: { code: failure.code, message: failure.message } };
      if (!(error instanceof HostError)) process.stderr.write(`admin: ${errorMessage(error)}\n`);
      if (!res.headersSent) send(res, status, payload);
      else res.destroy();
    }
  };
  // An archive upload can take longer than the default request timeout; only the operator's own
  // user can reach this socket. Shutdown gives open connections a separate, bounded grace period.
  const pending = new Set<Promise<unknown>>();
  let accepting = true;
  const server = createServer({ requestTimeout: 0 }, (req, res) => {
    if (!accepting) {
      sendUnavailable(res);
      return;
    }
    // Track the work and the response independently. A disconnect cannot end the handler's work.
    const work = Promise.resolve().then(() => handle(req, res));
    const task = Promise.allSettled([work, finished(res, { cleanup: true })]);
    pending.add(task);
    void task.then(() => {
      pending.delete(task);
    });
  });
  return {
    server,
    async drain(socketGraceMs) {
      accepting = false;
      server.closeIdleConnections();
      const cut = setTimeout(() => server.closeAllConnections(), socketGraceMs);
      try {
        await Promise.allSettled(pending);
      } finally {
        clearTimeout(cut);
      }
    },
  };
}
