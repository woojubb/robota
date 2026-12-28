import { ok as assert } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
  createFixtureWebRoot,
  loginClient,
  startHarness,
  type IApiReply,
  type IHarness,
} from '../../testing/harness.js';
import { programArgs } from '../../testing/program.js';
import {
  startStandInConnector,
  virtualHostFetch,
  type IStandInTool,
} from '../../testing/stand-in-connector.js';

const HOST = 'provisioned.stand-in.test';
const ENDPOINT = `https://${HOST}/mcp`;
const TOKEN = 'fixture-connector-token-012345';
const OTHER_TOKEN = 'different-fixture-token-0002';
const KEY = 'provision-notes';
const ROUTE = ['connectors', 'provision', KEY];
const SETTINGS = {
  title: 'Team notes',
  endpoint: ENDPOINT,
  auth: 'token',
  readTools: ['search_notes', 'list_titles'],
};
const TOOLS: readonly IStandInTool[] = [
  { name: 'search_notes', annotations: { readOnlyHint: true }, run: () => 'Found a note.' },
  { name: 'list_titles', annotations: { readOnlyHint: true }, run: () => 'A title' },
  {
    name: 'app_preview',
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ['app'] } },
    run: () => 'App only',
  },
  { name: 'read_extra', annotations: { readOnlyHint: true }, run: () => 'Outside the grant' },
  { name: 'create_note', annotations: { readOnlyHint: false }, run: () => 'Created a note' },
  { name: 'unknown_access', run: () => 'Unexpected call' },
  {
    name: 'contradictory',
    annotations: { readOnlyHint: true, destructiveHint: true },
    run: () => 'Unexpected call',
  },
];

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function call(agent: IHarness, method: string, segments: string[], body?: unknown) {
  return agent.capabilities.api({
    method,
    path: `/${segments.join('/')}`,
    segments,
    query: new URLSearchParams(),
    body,
  });
}

function connectorId(
  reply: IApiReply,
  field: 'connector' | 'operation',
  state: 'installed' | 'pending' = 'installed',
): string {
  expect(reply.status).toBe(200);
  const { body } = reply;
  assert(typeof body === 'object' && body !== null);
  if (field === 'operation') {
    assert('operation' in body && typeof body.operation === 'object' && body.operation !== null);
    assert('connectorId' in body.operation && typeof body.operation.connectorId === 'string');
    expect(body.operation).toMatchObject({ state });
    return body.operation.connectorId;
  }
  assert('connector' in body && typeof body.connector === 'object' && body.connector !== null);
  assert('id' in body.connector && typeof body.connector.id === 'string');
  return body.connector.id;
}

function signal() {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

async function world(
  options: {
    readonly open?: boolean;
    readonly gui?: boolean;
    readonly beforeDiscovery?: () => Promise<void>;
  } = {},
) {
  const stateDir = mkdtempSync(join(tmpdir(), 'connector-provisioning-'));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const webRoot = options.gui ? createFixtureWebRoot() : undefined;
  if (webRoot !== undefined) cleanup.push(() => rmSync(webRoot, { recursive: true, force: true }));
  const server = await startStandInConnector({
    access: options.open ? 'open' : { token: TOKEN },
    tools: TOOLS,
    publicBase: `https://${HOST}`,
  });
  cleanup.push(server.close);
  const transport = virtualHostFetch({ [HOST]: server.port });
  let discoveries = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'POST' && new URL(request.url).hostname === HOST) {
      const rpc: unknown = await request.clone().json();
      if (
        typeof rpc === 'object' &&
        rpc !== null &&
        'method' in rpc &&
        rpc.method === 'tools/list'
      ) {
        discoveries += 1;
        await options.beforeDiscovery?.();
      }
    }
    return transport(request);
  };
  const start = async () => {
    const agent = await startHarness({
      stateDir,
      ...(webRoot !== undefined && { gui: true, webRoot }),
      connectorNetwork: { fetch, lookup: async () => ['203.0.113.10'] },
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await agent.close();
    };
    cleanup.push(close);
    return { agent, close };
  };
  return { ...(await start()), start, server, stateDir, discoveries: () => discoveries };
}

function filesContaining(directory: string, value: string): string[] {
  const walk = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return walk(path);
      return entry.isFile() && readFileSync(path, 'utf8').includes(value)
        ? [relative(directory, path)]
        : [];
    });
  return walk(directory);
}

it('coalesces concurrent installs and serves receipts without discovery', async () => {
  const entered = signal();
  const release = signal();
  const w = await world({
    beforeDiscovery: () => {
      entered.release();
      return release.waiting;
    },
  });
  const payload = { ...SETTINGS, token: TOKEN };
  const first = call(w.agent, 'PUT', ROUTE, payload);
  try {
    await Promise.race([
      entered.waiting,
      first.then(() => {
        throw new Error('the installation ended before MCP discovery');
      }),
    ]);
    const pending = await call(w.agent, 'GET', ROUTE);
    expect(pending).toMatchObject({ status: 200, body: { operation: { state: 'pending' } } });
    const repeat = call(w.agent, 'PUT', ROUTE, payload);
    release.release();
    const [left, right] = await Promise.all([first, repeat]);
    expect(right).toEqual(left);
    const id = connectorId(left, 'operation');
    expect(await call(w.agent, 'GET', ROUTE)).toEqual(left);
    expect(
      await call(w.agent, 'PUT', ROUTE, {
        ...SETTINGS,
        title: '  Team   notes ',
        readTools: [...SETTINGS.readTools].reverse(),
        token: OTHER_TOKEN,
      }),
    ).toEqual(left);
    expect(w.discoveries()).toBe(1);
    expect(w.server.refusals()).toBe(0);
    expect(JSON.stringify(left.body)).not.toContain(TOKEN);
    expect(filesContaining(w.stateDir, TOKEN)).toEqual([join('connector-tokens', `${id}.json`)]);
    expect(filesContaining(w.stateDir, OTHER_TOKEN)).toEqual([]);

    const changed = await call(w.agent, 'PUT', ROUTE, { ...payload, title: 'Another connector' });
    expect(changed.status).toBe(409);
    expect((await w.agent.capabilities.connectors.list()).map((item) => item.connector.id)).toEqual(
      [id],
    );
  } finally {
    release.release();
    await first.catch(() => undefined);
  }
});

it('requires owner HTTP credentials and refuses invalid inputs before discovery', async () => {
  const w = await world({ gui: true });
  const { send } = await loginClient(w.agent);
  const path = ROUTE.join('/');
  const valid = { ...SETTINGS, token: TOKEN };
  expect((await send('GET', path, undefined, { cookie: false })).status).toBe(403);
  expect((await send('PUT', path, valid, { cookie: false })).status).toBe(403);
  expect((await send('PUT', path, valid, { write: false })).status).toBe(403);
  expect((await send('GET', path)).status).toBe(404);
  const invalid: ReadonlyArray<readonly [string[], unknown]> = [
    [['connectors', 'provision', 'unsafe key'], valid],
    [ROUTE, { ...valid, auth: 'oauth' }],
    [ROUTE, { ...valid, endpoint: `https://${HOST}/mcp?unexpected=yes` }],
    [ROUTE, { ...valid, readTools: [''] }],
    [ROUTE, { ...valid, unexpected: 'field' }],
    [ROUTE, { ...valid, token: undefined }],
  ];
  for (const [route, body] of invalid) {
    expect((await call(w.agent, 'PUT', route, body)).status).toBe(400);
  }
  expect((await send('GET', path)).status).toBe(404);
  expect(w.server.authorizations).toEqual([]);

  const allowed = await send('PUT', path, valid);
  connectorId(allowed, 'operation');
  expect(await send('GET', path)).toEqual(allowed);
  expect(w.discoveries()).toBe(1);
});

it.each(['missing_tool', 'create_note', 'unknown_access', 'contradictory', 'app_preview'])(
  'keeps the failure when the requested tool %s is not safe to read',
  async (tool) => {
    const w = await world();
    const payload = { ...SETTINGS, readTools: [tool], token: TOKEN };
    const failed = await call(w.agent, 'PUT', ROUTE, payload);
    expect(failed).toMatchObject({
      status: 200,
      body: { operation: { state: 'failed', reason: 'missing-read-tool' } },
    });
    expect(await call(w.agent, 'GET', ROUTE)).toEqual(failed);
    expect(await call(w.agent, 'PUT', ROUTE, { ...payload, token: undefined })).toEqual(failed);
    expect(w.discoveries()).toBe(1);
    expect(w.server.calls).toEqual([]);
    expect(await w.agent.capabilities.connectors.list()).toEqual([]);
    expect(filesContaining(w.stateDir, TOKEN)).toEqual([]);
  },
);

it('hides app-only reads from the model after provisioning and on rediscovery', async () => {
  const w = await world();
  const id = connectorId(
    await call(w.agent, 'PUT', ROUTE, { ...SETTINGS, token: TOKEN }),
    'operation',
  );
  const registry = w.agent.capabilities.connectors;
  const names = (await registry.describe(id)).tools?.map((tool) => tool.name);
  expect(names).toContain('search_notes');
  expect(names).not.toContain('app_preview');
  await expect(registry.read(id, 'app_preview', {})).rejects.toThrow(/no tool named/u);
  expect(w.server.calls).toEqual([]);
});

it('keeps a credential refusal terminal without storing or echoing either token', async () => {
  const w = await world();
  const rejected = await call(w.agent, 'PUT', ROUTE, { ...SETTINGS, token: OTHER_TOKEN });
  expect(rejected).toMatchObject({
    status: 200,
    body: { operation: { state: 'failed', reason: 'rejected' } },
  });
  const attempts = w.server.refusals();
  expect(attempts).toBeGreaterThan(0);
  expect(await call(w.agent, 'GET', ROUTE)).toEqual(rejected);
  expect(await call(w.agent, 'PUT', ROUTE, { ...SETTINGS, token: TOKEN })).toEqual(rejected);
  expect(w.server.refusals()).toBe(attempts);
  expect(w.server.authorizations).toHaveLength(attempts);
  expect(JSON.stringify(rejected.body)).not.toContain(OTHER_TOKEN);
  expect(filesContaining(w.stateDir, OTHER_TOKEN)).toEqual([]);
  expect(filesContaining(w.stateDir, TOKEN)).toEqual([]);
});

it('preserves owner decisions, unrelated connectors and the removed receipt after restart', async () => {
  const w = await world({ open: true });
  const manual = connectorId(
    await call(w.agent, 'POST', ['connectors'], {
      title: SETTINGS.title,
      endpoint: ENDPOINT,
      auth: 'none',
      kind: 'notes',
    }),
    'connector',
  );
  expect(
    (
      await call(w.agent, 'POST', ['connectors', manual, 'tools', 'search_notes'], {
        decision: 'blocked',
      })
    ).status,
  ).toBe(200);

  const payload = { ...SETTINGS, auth: 'none' };
  const installed = await call(w.agent, 'PUT', ROUTE, payload);
  const id = connectorId(installed, 'operation');
  expect(id).not.toBe(manual);
  const registry = w.agent.capabilities.connectors;
  expect(await registry.read(id, 'search_notes', {})).toMatchObject({ text: 'Found a note.' });
  for (const tool of ['read_extra', 'create_note', 'unknown_access', 'contradictory']) {
    await expect(registry.read(id, tool, {})).rejects.toThrow(/blocked/u);
  }
  await expect(registry.act(id, 'create_note', {})).rejects.toThrow(/blocked/u);
  await expect(registry.read(manual, 'search_notes', {})).rejects.toThrow(/blocked/u);
  expect(w.server.calls).toEqual(['search_notes {}']);

  for (const [tool, decision] of [
    ['create_note', 'write'],
    ['read_extra', 'read'],
  ] as const) {
    expect(
      (await call(w.agent, 'POST', ['connectors', id, 'tools', tool], { decision })).status,
    ).toBe(400);
  }
  const [blocked, replayed] = await Promise.all([
    call(w.agent, 'POST', ['connectors', id, 'tools', 'search_notes'], {
      decision: 'blocked',
    }),
    call(w.agent, 'PUT', ROUTE, payload),
  ]);
  expect(blocked.status).toBe(200);
  expect(replayed).toEqual(installed);
  await w.close();
  const { agent, close } = await w.start();
  const beforeReplay = w.discoveries();
  expect(await call(agent, 'PUT', ROUTE, payload)).toEqual(installed);
  expect(w.discoveries()).toBe(beforeReplay);
  await expect(agent.capabilities.connectors.read(id, 'search_notes', {})).rejects.toThrow(
    /blocked/u,
  );
  await expect(agent.capabilities.connectors.read(manual, 'search_notes', {})).rejects.toThrow(
    /blocked/u,
  );
  expect((await call(agent, 'POST', ['connectors', id, 'remove'])).status).toBe(200);
  const removed = await call(agent, 'GET', ROUTE);
  expect(removed).toMatchObject({
    status: 200,
    body: { operation: { connectorId: id, state: 'removed' } },
  });
  await close();
  const { agent: restarted } = await w.start();
  const beforeRemovedReplay = w.discoveries();
  expect(await call(restarted, 'GET', ROUTE)).toEqual(removed);
  expect(await call(restarted, 'PUT', ROUTE, payload)).toEqual(removed);
  expect(w.discoveries()).toBe(beforeRemovedReplay);
  expect((await restarted.capabilities.connectors.list()).map((item) => item.connector.id)).toEqual(
    [manual],
  );
});

it('recovers the pending operation after the installing process exits during discovery', async () => {
  const w = await world();
  const program = `
    import { readFileSync } from 'node:fs';
    import { startHarness } from ${JSON.stringify(new URL('../../testing/harness.ts', import.meta.url).href)};
    import { virtualHostFetch } from ${JSON.stringify(new URL('../../testing/stand-in-connector.ts', import.meta.url).href)};
    const { stateDir, host, port, route, body } = JSON.parse(readFileSync(0, 'utf8'));
    const transport = virtualHostFetch({ [host]: port });
    const agent = await startHarness({
      stateDir,
      connectorNetwork: {
        lookup: async () => ['203.0.113.10'],
        fetch: async (input, init) => {
          const req = new Request(input, init);
          if (req.method === 'POST' && (await req.clone().json()).method === 'tools/list') {
            process.stdout.write('probe-paused\\n');
            return new Promise(() => {});
          }
          return transport(req);
        },
      },
    });
    try {
      await agent.capabilities.api({
        method: 'PUT', path: '/' + route.join('/'), segments: route, query: new URLSearchParams(), body,
      });
    } finally {
      await agent.close();
    }
  `;
  const child = spawn(process.execPath, programArgs(program), {
    env: { ...process.env, HOME: w.stateDir, PRODUCT_USER_STATE_DIR: w.stateDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  const paused = signal();
  let output = '';
  let errors = '';
  child.stdout.on('data', (part: Buffer) => {
    output += part.toString();
    if (output.includes('probe-paused\n')) paused.release();
  });
  child.stderr.on('data', (part: Buffer) => {
    errors += part.toString();
  });
  const payload = { ...SETTINGS, token: TOKEN };
  child.stdin.end(
    JSON.stringify({
      stateDir: w.stateDir,
      host: HOST,
      port: w.server.port,
      route: ROUTE,
      body: payload,
    }),
  );
  let pendingId: string;
  try {
    await Promise.race([
      paused.waiting,
      exited.then(() => {
        throw new Error(`the installer exited before MCP discovery: ${errors}`);
      }),
    ]);
    pendingId = connectorId(await call(w.agent, 'GET', ROUTE), 'operation', 'pending');
    expect(filesContaining(w.stateDir, TOKEN)).toEqual([]);
  } finally {
    child.kill('SIGKILL');
    await exited;
  }

  const tokenDirectory = join(w.stateDir, 'connector-tokens');
  const credential = `${pendingId}.json`;
  writeFileSync(
    join(tokenDirectory, `${credential}.00000000-0000-4000-8000-000000000001.tmp`),
    JSON.stringify({ token: OTHER_TOKEN }),
    { mode: 0o600, flag: 'wx' },
  );

  await w.close();
  const { agent } = await w.start();
  const recovered = await call(agent, 'PUT', ROUTE, payload);
  const id = connectorId(recovered, 'operation');
  expect(id).toBe(pendingId);
  expect(readdirSync(tokenDirectory)).toEqual([credential]);
  expect(filesContaining(w.stateDir, TOKEN)).toEqual([join('connector-tokens', credential)]);
  expect(filesContaining(w.stateDir, OTHER_TOKEN)).toEqual([]);
  expect(await call(agent, 'GET', ROUTE)).toEqual(recovered);
  expect(await call(agent, 'PUT', ROUTE, SETTINGS)).toEqual(recovered);
  expect(w.discoveries()).toBe(1);
  const connectors = await agent.capabilities.connectors.list();
  expect(connectors.map((item) => item.connector.id)).toEqual([id]);
});
