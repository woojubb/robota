import { createHash, type Hash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { createManagedOpenAIProvider } from '@robota-sdk/agent-provider/openai/node';
import { executeTurn } from './agent.js';
import { hasTicket, secretMatches, uuid } from './auth.js';
import { type configuration, connectorId, validBearer } from './config.js';
import { Store, type Run } from './store.js';

class InvalidRequest extends Error {}
async function body(request: IncomingMessage, hash?: Hash): Promise<Record<string, unknown>> {
  let length = 0;
  const parts: Buffer[] = [];
  for await (const part of request) {
    const chunk = Buffer.from(part);
    length += chunk.length;
    if (length > 65536) throw new InvalidRequest();
    parts.push(chunk);
    hash?.update(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    /* Return a uniform client error. */
  }
  throw new InvalidRequest();
}
function send(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}
function event(res: ServerResponse, type: string, data: unknown): void {
  if (res.writableLength > 262144) {
    res.destroy();
    return;
  }
  res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
}
interface Live {
  output: string;
  listeners: Set<ServerResponse>;
  done: Promise<void>;
}

export function createRuntime(cfg: ReturnType<typeof configuration>, turn = executeTurn) {
  const managedProvider = cfg.managedOperations
    ? createManagedOpenAIProvider({
        stateDir: join(cfg.stateDir, 'model-operations'),
        baseURL: cfg.baseURL!,
        apiKey: cfg.apiKey,
        model: cfg.model,
        timeout: 60000,
        credentialGeneration: cfg.credentialGeneration,
      })
    : undefined;
  const store = new Store(cfg.stateDir, cfg.connectorTokens);
  let fence: string | undefined;
  let stopping = false;
  const retired = new Set<string>();
  const active = new Map<string, Live>();
  function launch(sid: string, id: string, message: string): Run {
    store.start(sid, id, message);
    const live: Live = { output: '', listeners: new Set(), done: Promise.resolve() };
    active.set(sid, live);
    live.done = Promise.resolve().then(async () => {
      try {
        const outcome = await turn(
          cfg,
          (c) => store.grant(c),
          store.history(sid),
          message,
          (delta) => {
            live.output += delta;
            for (const res of live.listeners) event(res, 'delta', { text: delta });
          },
          managedProvider,
        );
        store.finish(sid, id, outcome.response, outcome.history);
      } catch {
        store.fail(sid, id);
      } finally {
        const receipt = store.run(sid, id);
        for (const res of live.listeners) {
          event(res, 'terminal', receipt);
          res.end();
        }
        active.delete(sid);
      }
    });
    return store.run(sid, id)!;
  }
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const [empty, v1, resource, subject, sub, id, events, ...rest] = (req.url || '').split('/');
    if (req.method === 'GET' && req.url === '/health')
      return send(res, stopping ? 503 : 200, { ready: !stopping });
    if (empty !== '' || v1 !== 'v1' || rest.length) return send(res, 404, { error: 'not_found' });
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const owner = secretMatches(bearer, cfg.token);
    if (
      resource === 'maintenance' &&
      (subject === 'drain' || subject === 'resume') &&
      sub === undefined &&
      req.method === 'POST'
    ) {
      if (!owner) return send(res, 403, { error: 'forbidden' });
      const { operationId } = await body(req);
      if (typeof operationId !== 'string' || !uuid.test(operationId)) throw new InvalidRequest();
      if (subject === 'resume') {
        if (fence && fence !== operationId) return send(res, 409, { error: 'another_operation' });
        retired.add(operationId);
        fence = undefined;
      } else {
        if (retired.has(operationId) || (fence && fence !== operationId) || active.size > 0)
          return send(res, 409, { error: 'busy_or_cancelled' });
        fence = operationId;
      }
      return send(res, 200, { operationId, drained: fence === operationId });
    }
    if (
      resource === 'connectors' &&
      subject &&
      connectorId.test(subject) &&
      sub === 'grant' &&
      id === undefined &&
      ['GET', 'PUT', 'DELETE'].includes(req.method || '')
    ) {
      const c = cfg.recipe.connectors?.find((entry) => entry.id === subject);
      if (req.method === 'GET') {
        if (!owner && !hasTicket(bearer, cfg.token, 'gr1', subject))
          return send(res, 403, { error: 'forbidden' });
        return send(res, 200, {
          id: subject,
          tools: c ? store.grant(c).tools : [],
          revision: store.decision(subject),
        });
      }
      const write = req.method === 'PUT';
      const kind = write ? 'gw1' : 'gd1';
      // Authenticate the delegated scope before accepting a body. Verify its exact bytes and
      // expiry again after reading, immediately before the synchronous decision transaction.
      const claim = bearer.split('.')[1] || '';
      const [target, version, bodySha, ...extra] = claim.split('~');
      if (
        !owner &&
        (target !== subject ||
          !hasTicket(bearer, cfg.token, kind, claim) ||
          extra.length ||
          (write ? !/^[a-f0-9]{64}$/.test(bodySha || '') : bodySha !== undefined))
      )
        return send(res, 403, { error: 'forbidden' });
      const header = req.headers['if-match'];
      const match = typeof header === 'string' && /^"(initial|[a-f0-9-]{36})"$/.exec(header);
      if (!match || (match[1] !== 'initial' && !uuid.test(match[1])))
        return send(res, 412, { error: 'precondition_failed' });
      const expected = match[1];
      if (!owner && version !== expected) return send(res, 403, { error: 'forbidden' });
      let names: string[] = [];
      let token: string | undefined;
      if (write) {
        if (!c) return send(res, 404, { error: 'not_found' });
        const hash = createHash('sha256'),
          input = await body(req, hash);
        if (
          !owner &&
          (hash.digest('hex') !== bodySha || !hasTicket(bearer, cfg.token, kind, claim))
        )
          return send(res, 403, { error: 'forbidden' });
        if (
          !Array.isArray(input.tools) ||
          new Set(input.tools).size !== input.tools.length ||
          !input.tools.every(
            (name: unknown) => typeof name === 'string' && c.tools.includes(name),
          ) ||
          Object.keys(input).some((key) => !['tools', 'bearerToken', 'endpoint'].includes(key))
        )
          throw new InvalidRequest();
        names = input.tools;
        if (Object.hasOwn(input, 'bearerToken') || Object.hasOwn(input, 'endpoint')) {
          if (!names.length || !validBearer(input.bearerToken) || input.endpoint !== c.url)
            throw new InvalidRequest();
          token = input.bearerToken;
        }
      }
      if (stopping || fence) return send(res, 409, { error: 'draining' });
      const revision = store.changeGrant(subject, expected, write ? c : undefined, names, token);
      return revision
        ? send(res, 200, { id: subject, tools: names, revision })
        : send(res, 412, { error: 'precondition_failed' });
    }
    if (resource !== 'sessions' || !subject || !uuid.test(subject))
      return send(res, 404, { error: 'not_found' });
    if (!owner && !hasTicket(bearer, cfg.token, 's1', subject))
      return send(res, 403, { error: 'forbidden' });
    if (sub === undefined) {
      if (req.method === 'PUT') {
        if (stopping || fence) return send(res, 409, { error: 'draining' });
        return send(res, store.create(subject) ? 201 : 200, { id: subject });
      }
      if (req.method === 'GET' && store.exists(subject))
        return send(res, 200, { id: subject, runs: store.runs(subject) });
      return send(res, 404, { error: 'not_found' });
    }
    if (sub !== 'runs' || !id || !uuid.test(id) || !store.exists(subject))
      return send(res, 404, { error: 'not_found' });
    if (req.method === 'PUT' && events === undefined) {
      const input = await body(req);
      const message = input.message;
      if (
        Object.keys(input).length !== 1 ||
        typeof message !== 'string' ||
        !message.trim() ||
        message.length > 32768
      )
        throw new InvalidRequest();
      const existing = store.run(subject, id);
      if (existing)
        return existing.message !== message
          ? send(res, 409, { error: 'conflicting_run' })
          : send(res, existing.status === 'running' ? 202 : 200, existing);
      if (stopping || fence || active.has(subject)) return send(res, 409, { error: 'busy' });
      if (active.size >= 8) return send(res, 429, { error: 'busy' });
      return send(res, 202, launch(subject, id, message));
    }
    const run = store.run(subject, id);
    if (!run || req.method !== 'GET' || (events !== undefined && events !== 'events'))
      return send(res, 404, { error: 'not_found' });
    if (events === undefined) return send(res, 200, run);
    const live = run.status === 'running' ? active.get(subject) : undefined;
    if (live && live.listeners.size >= 16) return send(res, 429, { error: 'too_many_listeners' });
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });
    if (!live) {
      event(res, 'terminal', run);
      res.end();
      return;
    }
    event(res, 'snapshot', { text: live.output });
    live.listeners.add(res);
    res.on('close', () => {
      live.listeners.delete(res);
    });
  }
  const server = createServer({ headersTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    void route(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      send(res, err instanceof InvalidRequest ? 400 : 500, {
        error: err instanceof InvalidRequest ? 'invalid_request' : 'unavailable',
      });
    });
  });
  return {
    server,
    async close() {
      stopping = true;
      const closed = new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await Promise.all([...active.values()].map((live) => live.done));
      await closed;
      store.close();
      managedProvider?.closeJournal();
    },
  };
}
