import { afterEach, expect, it, vi } from 'vitest';

import { PlatformApiError } from '@robota-sdk/agent-platform/client';
import type { IConnectionView, IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';

const ENDPOINT = 'https://calendar.example.com/mcp';
const TOKEN = 'private-test-credential';
const NEXT_TOKEN = 'replacement-test-credential';

afterEach(() => vi.unstubAllGlobals());

type ToolReply = () => Promise<string | Response>;

function service(accepted: readonly string[] = [TOKEN], echo = false, result: ToolReply = async () => 'Friday') {
  const seen: { method: string; authorization: string | null; params?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get('authorization');
    const message = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: unknown };
    if (_input !== ENDPOINT || init?.redirect !== 'manual') throw new Error('Unexpected destination');
    seen.push({ method: message.method, authorization, params: message.params });
    if (!accepted.some((token) => authorization === `Bearer ${token}`))
      return new Response(null, { status: 401 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    const output = message.method === 'tools/call' ? await result() : '';
    if (output instanceof Response) return output;
    const reply = message.method === 'initialize'
      ? {
          protocolVersion: '2025-11-25', capabilities: { tools: {} },
          serverInfo: { name: echo ? TOKEN : 'Calendar', version: '1' },
        }
      : message.method === 'tools/list'
        ? { tools: [
            { name: 'list_events', description: 'Read events', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
            { name: 'post_event', description: 'Add an event', inputSchema: { type: 'object' } },
          ] }
        : { content: [{ type: 'text', text: output }] };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: reply }), {
      headers: { 'content-type': 'application/json' },
    });
  }));
  return seen;
}

it('keeps a token and discovered catalog in one person without offering a Platform tool', async () => {
  const seen = service();
  const person = stage({ locale: 'en' });
  const added = await person.request<{ connection: IConnectionView }>('POST /connections', {
    body: { name: 'calendar', url: ENDPOINT, token: TOKEN },
  });
  expect(added.status).toBe(200);
  const connection = added.body.connection;
  expect(connection).toMatchObject({
    authentication: 'token', state: 'discovered', enabledTools: [],
    tools: [{ name: 'list_events', readOnly: true }, { name: 'post_event' }],
  });
  expect(seen.map(({ method }) => method)).toEqual([
    'initialize', 'notifications/initialized', 'tools/list',
  ]);
  expect(seen.every(({ authorization }) => authorization === `Bearer ${TOKEN}`)).toBe(true);
  expect(JSON.stringify(connection)).not.toContain(TOKEN);
  expect(JSON.stringify((await person.request('GET /connections')).body)).not.toContain(TOKEN);
  expect(JSON.stringify((await person.request('GET /export')).body)).not.toContain(TOKEN);
  expect(person.ports.connections.forRun()).toEqual([]);
  expect(person.platform.runs.size).toBe(0);
  expect((await person.request(`PATCH /connections/${connection.id}`, {
    body: { enabledTools: ['list_events'] },
  })).status).toBe(200);
  expect(person.ports.connections.forRun()).toEqual([]);
  expect(person.ports.agent.compose({ words: 'Show events', searches: 0 }).request.tools)
    .not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'personal_calendar_0' })]));
  const other = stage({ locale: 'en' });
  expect(other.ports.connections.byName('calendar')).toBeUndefined();
  expect((await other.request(`PUT /connections/${connection.id}/token`, {
    body: { token: NEXT_TOKEN },
  })).status).toBe(404);

  person.restart();
  expect(person.ports.connections.byName('calendar')).toMatchObject({
    id: connection.id, authentication: 'token', state: 'discovered',
  });
  expect((await person.request(`DELETE /connections/${connection.id}`)).status).toBe(200);
  expect(person.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
});

it('verifies a replacement before removing the original credential and record identity', async () => {
  service([TOKEN]);
  const person = stage({ locale: 'en' });
  const added = await person.request<{ connection: IConnectionView }>('POST /connections', {
    body: { name: 'calendar', url: ENDPOINT, token: TOKEN },
  });
  const before = added.body.connection;
  const rejected = await person.request(`PUT /connections/${before.id}/token`, {
    body: { token: NEXT_TOKEN },
  });
  expect(rejected.status).toBe(422);
  expect(person.sql.all('SELECT token FROM connection_credentials')).toEqual([{ token: TOKEN }]);
  service([TOKEN, NEXT_TOKEN]);
  const replaced = await person.request<{ connection: IConnectionView }>(
    `PUT /connections/${before.id}/token`, { body: { token: NEXT_TOKEN } },
  );
  expect(replaced.status).toBe(200);
  expect(replaced.body.connection.id).not.toBe(before.id);
  expect(replaced.body.connection).toMatchObject({ authentication: 'token', state: 'discovered' });
  expect(person.sql.all('SELECT token FROM connection_credentials')).toEqual([{ token: NEXT_TOKEN }]);
  expect((await person.request(`PUT /connections/${before.id}/token`, {
    body: { token: TOKEN },
  })).status).toBe(404);
});

it('rejects reflected bearer material without saving any connection', async () => {
  service([TOKEN], true);
  const person = stage({ locale: 'en' });
  expect((await person.request('POST /connections', {
    body: { name: 'calendar', url: ENDPOINT, token: TOKEN },
  })).status).toBe(503);
  expect(person.sql.all('SELECT * FROM connections')).toEqual([]);
  expect(person.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
  expect(JSON.stringify(person.world.logs)).not.toContain(TOKEN);
});

async function ask(tool: 'list_events' | 'post_event', result?: ToolReply, days = ['Friday']) {
  const seen = service([TOKEN, NEXT_TOKEN], false, result);
  const s = stage({ locale: 'en' });
  const { body: { connection } } = await s.request<{ connection: IConnectionView }>('POST /connections', {
    body: { name: 'calendar', url: ENDPOINT, token: TOKEN },
  });
  await s.request(`PATCH /connections/${connection.id}`, { body: { enabledTools: [tool] } });
  const name = tool === 'list_events' ? 'personal_calendar_0' : 'personal_calendar_1';
  s.platform.state.script = () => [
    { calls: days.map((day) => ({ name, arguments: { day } })) },
    { output: 'Here is Friday.' },
  ];
  await s.request('POST /messages', {
    body: { id: 'message-calendar', text: '@calendar Friday', at: new Date(s.world.now).toISOString() },
  });
  await s.calm();
  const items = async () => (await s.request<{ items: IItem[] }>('GET /thread')).body.items;
  const cards = (await items()).flatMap((item) => item.cards ?? []).filter((item) => item.kind === 'mcp');
  const card = cards.find((item) => item.approval.arguments['day'] === 'Friday');
  const run = [...s.platform.runs.values()][0];
  if (!run || card?.kind !== 'mcp') throw new Error('Missing approval');
  expect(card.approval).toMatchObject({
    server: 'calendar', tool, url: ENDPOINT, arguments: { day: 'Friday' }, state: 'waiting',
  });
  expect(run.request.mcpServers).toBeUndefined();
  expect(run.request.tools?.filter(({ name: key }) => key.startsWith('personal_')).map((entry) => entry.name))
    .toEqual([name]);
  expect(JSON.stringify(run.request)).not.toContain(TOKEN);
  const calls = () => seen.filter(({ method }) => method === 'tools/call');
  expect(calls()).toEqual([]);
  const path = `POST /mcp-approvals/${card.approval.id}`;
  const decide = (approve: boolean) => s.request(path, { body: { approve } });
  return { s, run, items, path, calls, decide, id: connection.id, cards };
}

it('sends exactly the approved read from the right person after restart and cites the result', async () => {
  const { s, run, items, path, calls, decide } = await ask('list_events');
  expect((await stage().request(path, { body: { approve: true } })).status).toBe(404);
  s.restart();
  await decide(true);
  await s.calm();
  expect(calls()).toEqual([{
    method: 'tools/call', authorization: `Bearer ${TOKEN}`,
    params: { name: 'list_events', arguments: { day: 'Friday' } },
  }]);
  expect(run.answered[0]?.toolResults[0]).toMatchObject({
    output: expect.stringContaining('Friday'),
  });
  expect((await items()).find((item) => item.text === 'Here is Friday.')?.sources)
    .toEqual([{ title: 'calendar', url: ENDPOINT }]);
  expect(s.ports.connections.byName('calendar')?.state).toBe('responded');
  expect(JSON.stringify([run, s.world.logs, (await s.request('GET /export')).body])).not.toContain(TOKEN);
  expect(s.sql.all('SELECT * FROM connection_attempts')).toHaveLength(0);
});

it('withholds a rejected token after restart until its replacement is checked and tools are selected again', async () => {
  const { s, run, calls, decide, id } = await ask('post_event', async () => new Response(TOKEN, { status: 401 }));
  const other = stage();
  await other.request('POST /connections', { body: { name: 'calendar', url: ENDPOINT, token: TOKEN } });
  await decide(true);
  await s.calm();
  s.restart();
  await decide(true);
  await s.calm();
  expect(calls()).toHaveLength(1);
  expect(run.answered[0]?.toolResults[0]).toMatchObject({ isError: true });
  const listed = (await s.request('GET /connections')).body;
  expect(listed).toMatchObject({ connections: [{ id, needsSignIn: true }] });
  expect(JSON.stringify([listed, run, s.world.logs, (await s.request('GET /export')).body])).not.toContain(TOKEN);
  expect(await s.ports.connections.access(id)).toBeUndefined();
  expect(s.ports.connections.personal()).toEqual([]);
  expect(other.ports.connections.byName('calendar')).toMatchObject({ authentication: 'token' });
  expect(other.ports.connections.byName('calendar')?.needsSignIn).toBeFalsy();
  const path = `PUT /connections/${id}/token`;
  expect((await s.request(path, { body: { token: 'invalid-replacement-credential' } })).status).toBe(422);
  expect(s.ports.connections.byName('calendar')?.needsSignIn).toBe(true);
  const { body: { connection } } = await s.request<{ connection: IConnectionView }>(
    path, { body: { token: NEXT_TOKEN } },
  );
  expect(connection.needsSignIn).toBeFalsy();
  expect(connection.enabledTools).toEqual([]);
  expect(s.ports.connections.personal()).toEqual([]);
  await s.request(`PATCH /connections/${connection.id}`, { body: { enabledTools: ['list_events'] } });
  expect(s.ports.connections.personal().map((item) => item.id)).toEqual([connection.id]);
});

it('stops a second approved write during initialization when the first rejects the token', async () => {
  let waiting!: () => void;
  const secondStarted = new Promise<void>((resolve) => { waiting = resolve; });
  const { s, run, calls, cards } = await ask('post_event', async () => {
    await secondStarted;
    return new Response(null, { status: 401 });
  }, ['Friday', 'Saturday']);
  const record = s.ports.connections.rejected;
  let resume!: () => void;
  const rejected = new Promise<void>((resolve) => { resume = resolve; });
  s.ports.connections.rejected = (id, token) => {
    record(id, token);
    resume();
  };
  const fetch = globalThis.fetch;
  let initialized = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const message = JSON.parse(String(init?.body)) as { method: string };
    if (message.method === 'notifications/initialized' && ++initialized === 2) {
      waiting();
      await rejected;
    }
    return fetch(input, init);
  });
  expect(cards).toHaveLength(2);
  for (const { approval } of cards)
    await s.request(`POST /mcp-approvals/${approval.id}`, { body: { approve: true } });
  await s.calm();
  expect(initialized).toBe(2);
  expect(s.ports.connections.byName('calendar')?.needsSignIn).toBe(true);
  expect(calls()).toHaveLength(1);
  expect(run.answered[0]?.toolResults).toMatchObject([{ isError: true }, { isError: true }]);
  expect(s.sql.all('SELECT * FROM connection_attempts')).toEqual([]);
});

it.each([403, 503])('does not mistake an MCP %s for a rejected token', async (status) => {
  const { s, calls, decide, id } = await ask('post_event', async () => new Response(null, { status }));
  await decide(true);
  await s.calm();
  expect(calls()).toHaveLength(1);
  expect(s.ports.connections.personal().map((item) => item.id)).toEqual([id]);
});

it('ignores a rejected token response that arrives after replacement', async () => {
  let start!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const { s, run, calls, decide, id } = await ask('post_event', () => {
    start();
    return pending;
  });
  await decide(true);
  await started;
  const previous = s.calm();
  const replacement = await s.request<{ connection: IConnectionView }>(
    `PUT /connections/${id}/token`, { body: { token: NEXT_TOKEN } },
  );
  finish(new Response(TOKEN, { status: 401 }));
  await previous;
  await s.calm();
  expect(calls()).toHaveLength(1);
  const current = s.ports.connections.byName('calendar');
  expect(current).toMatchObject({ id: replacement.body.connection.id, enabledTools: [] });
  expect(current?.needsSignIn).toBeFalsy();
  expect((await s.ports.connections.access(replacement.body.connection.id))?.token).toBe(NEXT_TOKEN);
  for (const token of [TOKEN, NEXT_TOKEN])
    expect(JSON.stringify([current, run, s.world.logs, (await s.request('GET /export')).body])).not.toContain(token);
});

it('never sends a denied write', async () => {
  const { s, run, calls, decide } = await ask('post_event');
  await decide(false);
  await s.calm();
  expect(calls()).toEqual([]);
  expect(run.answered[0]?.toolResults[0]).toMatchObject({ isError: true });
});

it.each(['lost', 'reflected'])('reports an uncertain write once after a %s reply', async (what) => {
  const { s, run, items, calls, decide } = await ask('post_event', async () => {
    if (what === 'lost') throw new Error(TOKEN);
    return TOKEN;
  });
  await decide(true);
  await s.calm();
  s.restart();
  await decide(true);
  await s.until(s.world.now + 60_000);
  expect(calls()).toHaveLength(1);
  expect(run.answered[0]?.toolResults[0]).toMatchObject({ isError: true });
  expect(JSON.stringify([run, s.world.logs, await items()])).not.toContain(TOKEN);
  expect((await items()).some((item) => item.text.includes('Check there before trying again'))).toBe(true);
  expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
});

it('withdraws a waiting write and all grants after successful rotation', async () => {
  const { s, calls, decide, id } = await ask('post_event');
  expect((await s.request(`PUT /connections/${id}/token`, { body: { token: NEXT_TOKEN } })).status).toBe(200);
  await decide(true);
  await s.calm();
  expect(calls()).toEqual([]);
  expect(s.ports.connections.byName('calendar')?.enabledTools).toEqual([]);
  expect(s.ports.turns.view()).toBeUndefined();
});


it.each(['restart', 'disconnect'])('does not replay or claim a write interrupted by %s', async (reason) => {
  let start!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  let finish!: (result: string) => void;
  const pending = new Promise<string>((resolve) => { finish = resolve; });
  const { s, calls, items, decide, id } = await ask('post_event', () => {
    start();
    return pending;
  });
  await decide(true);
  await started;
  expect(s.sql.all('SELECT state FROM connection_attempts')).toEqual([{ state: 'sending' }]);
  const previous = s.calm();
  if (reason === 'restart') {
    s.restart();
    await s.until(s.world.now + 60_000);
  } else {
    expect((await s.request(`DELETE /connections/${id}`)).body)
      .toEqual({ removed: true, remoteRevocation: 'unsupported' });
    expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
  }
  finish('late result');
  await previous;
  await s.calm();
  expect(calls()).toHaveLength(1);
  const thread = await items();
  expect(thread.some((item) => item.text.includes('Check there before trying again'))).toBe(true);
  expect(JSON.stringify(thread)).not.toContain('late result');
  expect(s.ports.turns.view()).toBeUndefined();
});

it('never resends an approved write after the Platform loses its receipt', async () => {
  const { s, run, calls, decide } = await ask('post_event');
  const answer = s.host.platform.answerRun.bind(s.host.platform);
  s.host.platform.answerRun = async <TResult>(...args: Parameters<typeof answer>) => {
    await answer<TResult>(...args);
    throw new PlatformApiError('network', 0, 'Lost answer');
  };
  await decide(true);
  await s.calm();
  s.restart();
  await s.until(s.world.now + 60_000);
  expect(calls().map((entry) => entry.params)).toEqual([{ name: 'post_event', arguments: { day: 'Friday' } }]);
  expect(run.answered).toHaveLength(1);
  expect(s.ports.turns.view()).toBeUndefined();
});

it('erases credentials before account cleanup finishes and rejects a discovery that finishes late', async () => {
  service();
  const s = stage();
  await s.request('POST /connections', { body: { name: 'calendar', url: ENDPOINT, token: TOKEN } });
  expect(s.sql.all('SELECT * FROM connection_credentials')).toHaveLength(1);
  let resume!: () => void;
  const held = new Promise<void>((resolve) => { resume = resolve; });
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    await held;
    return fetch(ENDPOINT, init);
  });
  const checking = s.request('POST /connections', {
    body: { name: 'another', url: 'https://other.example.com/mcp', token: TOKEN },
  });
  await s.person.leave();
  resume();
  expect((await checking).status).not.toBe(200);
  expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
});
