import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configuration } from '../config.js';
import { createRuntime } from '../server.js';
import { Store } from '../store.js';

// A ticket is good for a while of the clock that signs and checks it, which stands still here.
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 31, 8) }));
afterEach(() => void vi.useRealTimers());

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  return 'http://127.0.0.1:' + address.port;
}
const token = 'isolated-test-operator-token-with-entropy';
function ticket(kind: string, id: string, ttl = 120): string {
  const data = [kind, id, Math.floor(Date.now() / 1000) + ttl].join('.');
  return data + '.' + createHmac('sha256', token).update(data).digest('base64url');
}
function config(dir: string, provider?: string) {
  return configuration({
    ROBOTA_AGENT_TOKEN: token,
    ROBOTA_AGENT_MODEL: 'fixture',
    ROBOTA_AGENT_API_KEY: 'fixture',
    ROBOTA_AGENT_BASE_URL: provider,
    ROBOTA_AGENT_STATE_DIR: dir,
    ROBOTA_AGENT_RECIPE_JSON: JSON.stringify({
      instructions: 'Use the service documentation.',
      knowledge: [{ title: 'Hours', text: 'We open on Friday.' }],
      connectors: [{ id: 'docs', url: 'https://docs.example.com/mcp', tools: ['search'] }],
    }),
  });
}
function request(url: string, method: string, bearer: string, payload?: unknown) {
  return fetch(url, {
    method,
    headers: { authorization: 'Bearer ' + bearer },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
  });
}
function mutation(
  url: string,
  method: 'PUT' | 'DELETE',
  revision: string,
  payload?: unknown,
  override?: string,
) {
  const raw = payload === undefined ? undefined : JSON.stringify(payload);
  const scope =
    'docs~' +
    revision +
    (method === 'PUT'
      ? '~' +
        createHash('sha256')
          .update(raw || '')
          .digest('hex')
      : '');
  const bearer = override || ticket(method === 'PUT' ? 'gw1' : 'gd1', scope);
  return fetch(url, {
    method,
    body: raw,
    headers: { authorization: 'Bearer ' + bearer, 'if-match': '"' + revision + '"' },
  });
}
async function verifyRuntimeToolTurn(managedOperations: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'robota-managed-agent-'));
  const operationIds: Array<string | undefined> = [];
  const fixtureCalls: Array<{
    tools?: Array<{ function: { name: string } }>;
    messages: Array<{ role: string; content: string }>;
  }> = [];
  const provider = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const input = JSON.parse(text);
    operationIds.push(req.headers['idempotency-key'] as string | undefined);
    fixtureCalls.push(input);
    const askTool = fixtureCalls.length === 1;
    const reply = input.messages.some(
      (m: { role: string; content: string }) => m.role === 'tool' && m.content.includes('Friday'),
    )
      ? 'Friday.'
      : 'Done.';
    const delta = askTool
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'SearchKnowledge', arguments: '{"query":"Hours"}' },
            },
          ],
        }
      : { role: 'assistant', content: reply };
    const frame = (data: unknown, end: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'local',
        model: 'fixture',
        created: 1,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: data, finish_reason: end }],
      }) +
      '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, askTool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  const cfg = { ...config(dir, (await listen(provider)) + '/v1'), managedOperations };
  // A configured but unreachable optional service must not take local knowledge or conversations down.
  cfg.recipe.connectors![0].url = 'https://127.0.0.1/mcp';
  let app = createRuntime(cfg);
  const sid = randomUUID(),
    rid = randomUUID(),
    bearer = ticket('s1', sid);
  try {
    let base = await listen(app.server),
      session = base + '/v1/sessions/' + sid,
      run = session + '/runs/' + rid;
    expect(
      (await mutation(base + '/v1/connectors/docs/grant', 'PUT', 'initial', { tools: ['search'] }))
        .status,
    ).toBe(200);
    expect((await request(session, 'PUT', ticket('s1', randomUUID()))).status).toBe(403);
    expect((await request(session, 'PUT', ticket('s1', sid, -1))).status).toBe(403);
    expect((await request(session, 'PUT', ticket('s1', sid, 3600))).status).toBe(403);
    expect((await request(session, 'PUT', bearer)).status).toBe(201);
    expect((await request(session, 'PUT', bearer)).status).toBe(200);
    expect((await request(run, 'PUT', bearer, { message: 'What hours?' })).status).toBe(202);
    expect(await (await request(run + '/events', 'GET', bearer)).text()).toContain(
      '"status":"completed"',
    );
    expect(await (await request(run, 'GET', bearer)).json()).toMatchObject({ response: 'Friday.' });
    expect(fixtureCalls[0].tools?.map((t) => t.function.name)).toEqual(['SearchKnowledge']);
    expect(
      fixtureCalls[1].messages.some((m) => m.role === 'tool' && m.content.includes('Friday')),
    ).toBe(true);
    await app.close();
    app = createRuntime(cfg);
    base = await listen(app.server);
    session = base + '/v1/sessions/' + sid;
    run = session + '/runs/' + rid;
    expect((await request(run, 'PUT', bearer, { message: 'What hours?' })).status).toBe(200);
    expect((await request(run, 'PUT', bearer, { message: 'different' })).status).toBe(409);
    expect(fixtureCalls).toHaveLength(2);
    const next = session + '/runs/' + randomUUID();
    expect((await request(next, 'PUT', bearer, { message: 'What did I ask?' })).status).toBe(202);
    expect(await (await request(next + '/events', 'GET', bearer)).text()).toContain(
      '"status":"completed"',
    );
    expect(
      fixtureCalls[2].messages.some((m) => m.role === 'user' && m.content === 'What hours?'),
    ).toBe(true);
    expect(fixtureCalls[2].messages.some((m) => m.role === 'tool')).toBe(true);
    const grant = base + '/v1/connectors/docs/grant';
    const previous = await (await request(grant, 'GET', ticket('gr1', 'docs'))).json();
    expect(previous.tools).toEqual(['search']);
    expect(
      (await mutation(grant, 'PUT', previous.revision, { tools: ['search'] }, bearer)).status,
    ).toBe(403);
    expect((await mutation(grant, 'PUT', previous.revision, { tools: ['write'] })).status).toBe(
      400,
    );
    expect((await mutation(grant, 'DELETE', previous.revision)).status).toBe(200);
    if (managedOperations) {
      expect(operationIds).toHaveLength(3);
      expect(new Set(operationIds).size).toBe(3);
      for (const id of operationIds) expect(id).toMatch(/^[a-f0-9-]{36}$/);
    } else {
      expect(operationIds.every((id) => id === undefined)).toBe(true);
    }
  } finally {
    await app.close();
    provider.close();
    rmSync(dir, { recursive: true });
  }
}

it('streams an actual SDK tool turn, preserves native history across restart and scopes tickets and replay', () =>
  verifyRuntimeToolTurn(false));

it.skipIf(process.platform === 'win32')(
  'sends independent model operation IDs for the original call, its tool continuation and the next run',
  () => verifyRuntimeToolTurn(true),
);

it('refuses concurrent runs, drains only after commit and rejects late cancelled drains', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'robota-managed-drain-'));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const app = createRuntime(config(dir), async () => {
    await pending;
    return { response: 'ok', history: [] };
  });
  try {
    const base = await listen(app.server);
    const sid = randomUUID(),
      bearer = ticket('s1', sid),
      session = base + '/v1/sessions/' + sid,
      run = session + '/runs/' + randomUUID();
    const operationId = randomUUID(),
      op = { operationId },
      drain = base + '/v1/maintenance/drain',
      resume = base + '/v1/maintenance/resume';
    await request(session, 'PUT', bearer);
    expect((await request(run, 'PUT', bearer, { message: 'one' })).status).toBe(202);
    expect(
      (await request(session + '/runs/' + randomUUID(), 'PUT', bearer, { message: 'two' })).status,
    ).toBe(409);
    expect((await request(drain, 'POST', bearer, op)).status).toBe(403);
    expect((await request(drain, 'POST', token, op)).status).toBe(409);
    finish();
    await (await request(run + '/events', 'GET', bearer)).text();
    expect((await request(drain, 'POST', token, op)).status).toBe(200);
    expect(
      (await request(session + '/runs/' + randomUUID(), 'PUT', bearer, { message: 'later' }))
        .status,
    ).toBe(409);
    expect((await request(resume, 'POST', token, { operationId: randomUUID() })).status).toBe(409);
    expect((await request(resume, 'POST', token, op)).status).toBe(200);
    expect((await request(drain, 'POST', token, op)).status).toBe(409);
  } finally {
    finish();
    await app.close();
    rmSync(dir, { recursive: true });
  }
});

it('recovers unfinished durable runs without replay and invalidates grants on endpoint or allowlist change', () => {
  const dir = mkdtempSync(join(tmpdir(), 'robota-managed-store-'));
  let store = new Store(dir);
  const id = randomUUID(),
    run = randomUUID(),
    connector = { id: 'docs', url: 'https://docs.example.com/mcp', tools: ['a'] };
  try {
    store.create(id);
    store.start(id, run, 'unfinished');
    store.changeGrant(connector.id, 'initial', connector, ['a']);
    store.close();
    store = new Store(dir);
    expect(store.run(id, run)).toMatchObject({ status: 'interrupted', message: 'unfinished' });
    expect(store.grant(connector).tools).toEqual(['a']);
    expect(store.grant({ ...connector, url: 'https://another.example/mcp' }).tools).toEqual([]);
    expect(store.grant({ ...connector, tools: ['a', 'b'] }).tools).toEqual([]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true });
  }
});

it('binds private grants to a definition, restores them after rollback and revokes them across definitions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'robota-managed-private-'));
  const cfg = config(dir);
  const current = cfg.recipe.connectors![0],
    next = { ...current, url: 'https://other.example.com/mcp' };
  const credential = 'unique-private-connector-wire-fixture',
    nextKey = 'second-fixture-key';
  const app = createRuntime(cfg);
  const endpoint = (await listen(app.server)) + '/v1/connectors/docs/grant';
  try {
    const missing = { tools: ['search'], bearerToken: credential };
    expect((await mutation(endpoint, 'PUT', 'initial', missing)).status).toBe(400);
    expect(
      (await mutation(endpoint, 'PUT', 'initial', { ...missing, endpoint: next.url })).status,
    ).toBe(400);
    expect(
      (
        await mutation(endpoint, 'PUT', 'initial', {
          ...missing,
          endpoint: current.url,
          bearerToken: 'bad"token',
        })
      ).status,
    ).toBe(400);
    const payload = { ...missing, endpoint: current.url };
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const bound = ticket('gw1', 'docs~initial~' + hash);
    expect(
      (await mutation(endpoint, 'PUT', 'initial', { ...payload, bearerToken: nextKey }, bound))
        .status,
    ).toBe(403);
    expect(
      (await mutation(endpoint, 'PUT', 'initial', payload, ticket('gd1', 'docs~initial'))).status,
    ).toBe(403);
    expect((await request(endpoint, 'PUT', token, payload)).status).toBe(412);
    const receipt = await (await mutation(endpoint, 'PUT', 'initial', payload, bound)).json();
    expect(receipt).toEqual({
      id: 'docs',
      tools: ['search'],
      revision: expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
  } finally {
    await app.close();
  }
  try {
    const v2 = createRuntime({ ...cfg, recipe: { connectors: [next] } });
    await listen(v2.server);
    await v2.close();
    let store = new Store(dir);
    expect(store.grant(next).tools).toEqual([]);
    expect(store.grant(current).bearerToken).toBe(credential);
    const retained = store.grant(current).revision;
    expect(
      store.changeGrant(current.id, 'initial', current, ['search'], credential),
    ).toBeUndefined();
    expect(store.grant(current).revision).toBe(retained);
    const v2Decision = store.changeGrant(
      next.id,
      store.decision(next.id),
      next,
      ['search'],
      nextKey,
    )!;

    store.close();
    store = new Store(dir);
    expect(store.grant(next).bearerToken).toBe(nextKey);
    expect(store.grant(current).bearerToken).toBe(credential);
    store.close();
    expect(readFileSync(join(dir, 'agent.sqlite')).includes(Buffer.from(credential))).toBe(false);
    const removed = createRuntime({ ...cfg, recipe: {} });
    const b = await listen(removed.server);
    try {
      const grant = b + '/v1/connectors/docs/grant';
      const cleared = await (await mutation(grant, 'DELETE', v2Decision)).json();
      expect(cleared.tools).toEqual([]);
      expect((await mutation(grant, 'DELETE', v2Decision)).status).toBe(412);
      expect(cleared.revision).not.toBe(v2Decision);
    } finally {
      await removed.close();
    }
    store = new Store(dir);
    expect(store.grant(current).tools).toEqual([]);
    expect(store.grant(next).tools).toEqual([]);
    store.close();
    const prior = createRuntime(cfg),
      location = (await listen(prior.server)) + '/v1/connectors/docs/grant';
    try {
      expect(
        (
          await mutation(location, 'PUT', 'initial', {
            tools: ['search'],
            endpoint: current.url,
            bearerToken: credential,
          })
        ).status,
      ).toBe(412);
      const proof = await (await request(location, 'GET', ticket('gr1', 'docs'))).json();
      expect(proof.tools).toEqual([]);
      expect((await mutation(location, 'DELETE', proof.revision)).status).toBe(200);
    } finally {
      await prior.close();
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
