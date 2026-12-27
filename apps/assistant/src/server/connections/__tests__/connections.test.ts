import { describe, expect, it } from 'vitest';
import type { TAgentRun } from '@robota-sdk/agent-platform-robota/contract';

import type { IConnectionView } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import { createStore } from '../../turns/store';
import { createConnections } from '..';
import { McpDiscoveryFailure } from '../discovery';

const found = async () => ({
  server: 'Calendar service',
  tools: [
    { name: 'list_events', description: 'List events' },
    { name: 'create_event', description: 'Create an event' },
  ],
});

function setting() {
  const s = stage();
  const connections = createConnections(s.core, s.ports, found);
  const input = (body: Record<string, unknown> = {}, id = '') => ({
    params: [id], query: {}, body, session: 'session-1',
  });
  const add = async (name = 'calendar', url = 'https://calendar.example/mcp') =>
    (await connections.feature.routes['POST /connections'](input({ name, url }))).connection;
  const change = async (id: string, enabledTools: string[]) =>
    (await connections.feature.routes['PATCH /connections/:id'](input({ enabledTools }, id))).connection;
  const remove = async (id: string) =>
    connections.feature.routes['DELETE /connections/:id'](input({}, id));
  return { s, connections, input, add, change, remove };
}

describe('remote MCP services of one person', () => {
  it('keeps discovery separate from tool grants and uses exact always-approved tool names', async () => {
    const { s, connections, add, change } = setting();
    const first = await add();
    expect(first).toMatchObject({
      name: 'calendar', method: 'mcp', authentication: 'none', state: 'discovered',
      server: 'Calendar service', enabledTools: [],
      tools: [{ name: 'list_events' }, { name: 'create_event' }],
    });
    expect(connections.port.forRun()).toEqual([]);
    await change(first.id, ['list_events']);
    expect(connections.port.forRun()).toEqual([{
      name: 'calendar', url: 'https://calendar.example/mcp',
      allowedTools: ['list_events'], requireApproval: 'always',
    }]);
    expect(s.ports.agent.compose({ words: '@calendar What is on my calendar?', searches: 0 })
      .request.mcpServers).toEqual(connections.port.forRun());
    expect(s.ports.agent.compose({ words: 'What is on my calendar?', searches: 0 })
      .request.mcpServers).toBeUndefined();
    expect(s.ports.agent.compose({
      words: '', searches: 0,
      own: { occurrence: 'briefing', kind: 'briefing', title: 'Today', tellAt: s.world.now },
    }).request.mcpServers).toBeUndefined();
    s.restart();
    expect(s.ports.connections.forRun()).toEqual(connections.port.forRun());
    expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
  });

  it('rejects invented tool grants, malformed names and unsafe URLs', async () => {
    const { connections, add, change } = setting();
    const first = await add();
    await expect(change(first.id, ['delete_everything'])).rejects.toMatchObject({ code: 'invalid' });
    await expect(change(first.id, ['list_events', 'list_events'])).rejects.toMatchObject({ code: 'invalid' });
    await expect(add('Not safe')).rejects.toMatchObject({ code: 'invalid' });
    await expect(add('other', 'http://calendar.example/mcp')).rejects.toMatchObject({ code: 'invalid' });
    expect(connections.feature.routes['GET /connections']().connections).toHaveLength(1);
  });

  it('has idempotent creation and deletion and never shares one person\'s record with another', async () => {
    const { s, connections, add, change, remove } = setting();
    const first = await add();
    expect((await add()).id).toBe(first.id);
    await change(first.id, ['create_event']);
    const other = stage();
    expect(other.ports.connections.byName('calendar')).toBeUndefined();
    expect(other.ports.connections.forRun()).toEqual([]);
    expect(connections.feature.export?.()).toMatchObject({
      connections: [{ id: first.id, enabledTools: ['create_event'] }],
    });
    expect(await remove(first.id)).toEqual({ removed: true });
    expect(await remove(first.id)).toEqual({ removed: true });
    expect(s.ports.connections.forRun()).toEqual([]);
  });

  it('limits the number of services without affecting a second person', async () => {
    const { add } = setting();
    const added: IConnectionView[] = [];
    for (let n = 0; n < 5; n += 1)
      added.push(await add(`service-${n}`, `https://service-${n}.example/mcp`));
    expect(added).toHaveLength(5);
    await expect(add('extra', 'https://extra.example/mcp')).rejects.toMatchObject({ code: 'full' });
    expect(await setting().add('extra', 'https://extra.example/mcp')).toMatchObject({ name: 'extra' });
  });

  it('reports a sign-in challenge without saving a connection', async () => {
    const { s, input } = setting();
    const challenged = createConnections(s.core, s.ports, async () => {
      throw new McpDiscoveryFailure('sign_in');
    });
    await expect(challenged.feature.routes['POST /connections'](
      input({ name: 'private', url: 'https://private.example/mcp' }),
    )).rejects.toMatchObject({ code: 'sign_in_required' });
    expect(s.ports.connections.forRun()).toEqual([]);
  });

  it.each([
    ['a.b', 'a_b'],
    ['a\u{1f4c5}b', 'a__b'],
    ['a'.repeat(64) + 'x', 'a'.repeat(64) + 'y'],
  ])('does not grant two tools that would become the same model tool as %s', async (a, b) => {
    const { s, input } = setting();
    const colliding = createConnections(s.core, s.ports, async () => ({
      server: 'Ambiguous',
      tools: [
        { name: a, description: 'First' },
        { name: b, description: 'Second' },
      ],
    }));
    await expect(colliding.feature.routes['POST /connections'](
      input({ name: 'ambiguous', url: 'https://ambiguous.example/mcp' }),
    )).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('withdraws a waiting external call when its grant or connection is removed', async () => {
    const { s, add, change, remove } = setting();
    const first = await add();
    await change(first.id, ['create_event']);
    s.ports.mcpApprovals.snapshot('run-a', s.ports.connections.forRun());
    const request = (id: string) => ({
      id, name: 'calendar__create_event', server: 'calendar', arguments: { title: 'Meeting' },
    });
    const deadline = new Date(s.world.now + 60_000).toISOString();
    expect(s.ports.mcpApprovals.ensure('run-a', 'action-a', deadline, request('call-a'))).toBe(false);
    await change(first.id, []);
    expect(s.sql.all("SELECT state FROM mcp_approvals WHERE call = 'call-a'")[0]?.['state'])
      .toBe('declined');
    await change(first.id, ['create_event']);
    s.ports.mcpApprovals.snapshot('run-b', s.ports.connections.forRun());
    expect(s.ports.mcpApprovals.ensure('run-b', 'action-b', deadline, request('call-b'))).toBe(false);
    await remove(first.id);
    expect(s.sql.all("SELECT state FROM mcp_approvals WHERE call = 'call-b'")[0]?.['state'])
      .toBe('declined');
  });

  it('keeps independently indexed personal tools through token registration and replacement', async () => {
    const { s, input, change } = setting();
    const names = ['list\u{1f4c5}events', 'list__events'];
    const connections = createConnections(s.core, s.ports, async () => ({
      server: 'Calendar',
      tools: names.map((name) => ({ name, description: 'List', inputSchema: { type: 'object' } })),
    }));
    const { routes } = connections.feature;
    const { connection } = await routes['POST /connections'](input({
      name: 'calendar', url: 'https://calendar.example/mcp', token: 'synthetic-credential-a',
    }));
    await change(connection.id, names);
    const next = await routes['PUT /connections/:id/token'](input({
      token: 'synthetic-credential-b',
    }, connection.id));
    expect(next.connection.enabledTools).toEqual([]);
    await change(next.connection.id, names);
    expect(s.ports.connections.forRun()).toEqual([]);
    const offered = s.ports.agent.compose({ words: '@calendar list', searches: 0 }).request.tools;
    expect(offered?.filter(({ name }) => name.startsWith('personal_')).map(({ name }) => name))
      .toEqual(['personal_calendar_0', 'personal_calendar_1']);
    names[1] = names[0];
    await expect(routes['PUT /connections/:id/token'](input({
      token: 'synthetic-credential-c',
    }, next.connection.id))).rejects.toMatchObject({ code: 'unavailable' });
    expect(s.ports.connections.byName('calendar')?.id).toBe(next.connection.id);
  });

  it('keeps a saved decision bound to its original service, tool and arguments', async () => {
    const { s, add, change } = setting();
    const { id } = await add();
    await change(id, ['list_events', 'create_event']);
    const servers = s.ports.connections.forRun();
    s.ports.mcpApprovals.snapshot('run', servers);
    const call = {
      id: 'requested', name: 'calendar__list_events', server: 'calendar', arguments: { day: 'Friday' },
    };
    const deadline = new Date(s.world.now + 60_000).toISOString();
    expect(s.ports.mcpApprovals.ensure('run', 'action', deadline, call)).toBe(false);
    s.sql.run("UPDATE mcp_approvals SET state = 'approved' WHERE call = ?", call.id);
    const approved = (patch: Partial<typeof call> = {}) =>
      s.ports.mcpApprovals.decision('run', 'action', { ...call, ...patch }).approve;
    expect(approved()).toBe(true);
    expect(approved({ server: 'other' })).toBe(false);
    expect(approved({ name: 'calendar__create_event' })).toBe(false);
    expect(approved({ arguments: { day: 'Sunday' } })).toBe(false);

    const tools = ['list_events', 'list.events'].map((name) => ({ name, description: 'List' }));
    s.sql.run('UPDATE connections SET tools = ? WHERE id = ?', JSON.stringify(tools), id);
    expect(approved()).toBe(false);
    expect(s.ports.mcpApprovals.current('run', servers)).toBe(false);
    await expect(change(id, ['list_events'])).rejects.toMatchObject({ code: 'unavailable' });
    expect((await change(id, [])).enabledTools).toEqual([]);
  });

  it('stops a prepared request with old grants and tells the person why', async () => {
    const { s, add, change } = setting();
    const first = await add();
    await change(first.id, ['list_events']);
    const store = createStore(s.sql);
    store.insert({
      id: 'prepared-turn', lane: 'asked', run: 'prepared-run',
      tryAt: s.world.now, giveUpAt: s.world.now + 60_000,
    });
    store.set('prepared-turn', {
      state: 'ready',
      request: JSON.stringify({ request: { mcpServers: s.ports.connections.forRun() } }),
    });
    await change(first.id, []);
    expect(store.byId('prepared-turn')?.state).toBe('stopped');
    const thread = await s.request<{ items: { cause: string; text: string }[] }>('GET /thread');
    expect(thread.body.items.some(({ cause, text }) => cause === 'notice' && text.length > 0))
      .toBe(true);
  });

  it('records a response only for a successful approved result on the pinned selected service', async () => {
    const { s, add, change } = setting();
    const first = await add();
    await change(first.id, ['list_events']);
    const server = s.ports.connections.forRun()[0];
    if (!server) throw new Error('A granted server is missing');
    const submitted = JSON.stringify({ request: { mcpServers: [server] } });
    s.ports.mcpApprovals.snapshot('run-result', [server]);
    const call = {
      id: 'call-result', name: 'calendar__list_events', server: 'calendar',
      arguments: { day: 'Friday' },
    };
    const deadline = new Date(s.world.now + 60_000).toISOString();
    expect(s.ports.mcpApprovals.ensure('run-result', 'action-result', deadline, call)).toBe(false);
    const steps = [
      { type: 'tool_call', ...call },
      { type: 'tool_result', id: call.id, name: call.name, server: call.server, output: 'One event' },
    ];
    const record = (given: unknown[], body = submitted, id = 'run-result') =>
      s.core.change(() => s.ports.connections.recordResults(
        { id, status: 'succeeded', steps: given } as TAgentRun,
        body,
      ));
    record(steps);
    record([{ ...steps[0] }, { ...steps[1], isError: true }]);
    record([steps[1]]);
    record(steps, JSON.stringify({ request: { mcpServers: [{ ...server, url: 'https://other.example/mcp' }] } }));
    record(steps, submitted, 'other-run');
    expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
    s.sql.run("UPDATE mcp_approvals SET state = 'approved' WHERE call = ?", call.id);
    record(steps);
    expect(s.ports.connections.byName('calendar')).toMatchObject({
      state: 'responded', lastUsedAt: new Date(s.world.now).toISOString(),
    });
  });
});
