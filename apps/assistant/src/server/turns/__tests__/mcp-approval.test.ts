import { expect, it } from 'vitest';
import { PlatformApiError } from '@robota-sdk/agent-platform/client';

import type { IItem, IMcpApprovalView } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import { createConnections } from '../../connections';

const service = (name = 'list.events') => async () => ({
  server: 'Calendar',
  tools: [{ name, description: 'Find events' }],
});

async function connected(tool = 'list.events') {
  const s = stage({ locale: 'en' });
  const connections = createConnections(s.core, s.ports, service(tool));
  const added = await connections.feature.routes['POST /connections']({
    params: [], query: {}, body: { name: 'calendar', url: 'https://calendar.example/mcp' },
    session: 'session-1',
  });
  await connections.feature.routes['PATCH /connections/:id']({
    params: [added.connection.id], query: {}, body: { enabledTools: [tool] },
    session: 'session-1',
  });
  const unrelated = await connections.feature.routes['POST /connections']({
    params: [], query: {}, body: { name: 'notes', url: 'https://notes.example/mcp' },
    session: 'session-1',
  });
  await connections.feature.routes['PATCH /connections/:id']({
    params: [unrelated.connection.id], query: {}, body: { enabledTools: [tool] },
    session: 'session-1',
  });
  return s;
}

async function ask(s: Awaited<ReturnType<typeof connected>>, name = 'calendar__list_events') {
  s.platform.state.script = () => [
    {
      calls: [{
        name, server: 'calendar', arguments: { day: 'Friday' },
      }],
    },
    { output: 'Your calendar has an event on Friday.' },
  ];
  const posted = await s.request('POST /messages', {
    body: { id: 'message-calendar', text: '@calendar What is on Friday?', at: new Date(s.world.now).toISOString() },
  });
  expect(posted.status).toBe(200);
  await s.calm();
  const run = [...s.platform.runs.values()][0];
  expect(run).toBeDefined();
  const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
    .flatMap((item) => item.cards ?? [])
    .find((item) => item.kind === 'mcp');
  if (!card || card.kind !== 'mcp' || !run) throw new Error('MCP approval card is missing');
  return { run, approval: card.approval };
}

it.each([
  ['list.events', 'calendar__list_events'],
  ['list\u{1f4c5}events', 'calendar__list__events'],
])('holds the exact %s call, survives restart and answers with the saved approval once', async (tool, name) => {
  const s = await connected(tool);
  const { run, approval } = await ask(s, name);
  expect(run.status).toBe('requires_action');
  expect(run.answered).toHaveLength(0);
  expect(approval).toMatchObject({
    service: 'calendar', url: 'https://calendar.example/mcp', tool,
    arguments: { day: 'Friday' }, state: 'waiting',
  } satisfies Partial<IMcpApprovalView>);
  expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
  expect(Date.parse(approval.expiresAt) - s.world.now).toBe(15 * 60_000);
  expect(run.request.mcpServers).toMatchObject([{
    name: 'calendar', allowedTools: [tool], requireApproval: 'always',
  }]);
  expect(run.request.mcpServers).toHaveLength(1);
  expect(run.request.tools?.every(({ name }) => name === 'recall' || name === 'list_entries'))
    .toBe(true);

  s.restart();
  const other = stage({ locale: 'en' });
  expect((await other.request(`POST /mcp-approvals/${approval.id}`, {
    body: { approve: true },
  })).status).toBe(404);

  const answer = await s.request<{ approval: IMcpApprovalView }>(
    `POST /mcp-approvals/${approval.id}`,
    { body: { approve: true } },
  );
  expect(answer.status).toBe(200);
  expect(answer.body.approval.state).toBe('approved');
  await s.calm();
  expect(run.answered).toHaveLength(1);
  expect(run.answered[0]?.toolResults).toEqual([
    { toolCallId: run.action?.request.toolCalls[0]?.id ?? 'call_1_0', approve: true },
  ]);
  const items = (await s.request<{ items: IItem[] }>('GET /thread')).body.items;
  expect(items.find((item) => item.text.includes('Friday.'))?.sources).toEqual([
    { title: 'calendar', url: 'https://calendar.example/mcp' },
  ]);
  expect(s.ports.connections.byName('calendar')?.state).toBe('responded');
  expect(s.ports.connections.byName('calendar')?.lastUsedAt).toBeDefined();
  expect(s.ports.connections.byName('notes')?.state).toBe('discovered');
});

it('refuses an old waiting grant that is ambiguous on the platform, keeping its saved card readable', async () => {
  const s = await connected('list__events');
  const { approval } = await ask(s, 'calendar__list__events');
  const names = ['list__events', 'list\u{1f4c5}events'];
  s.sql.run("UPDATE connections SET tools = ?, enabled_tools = ? WHERE name = 'calendar'",
    JSON.stringify(names.map((name) => ({ name, description: 'List' }))), JSON.stringify(names));
  s.restart();
  expect(s.ports.connections.byName('calendar')?.enabledTools).toEqual(names);
  expect(s.ports.mcpApprovals.view(approval.id)?.tool).toBe('list__events');
  const answer = await s.request<{ approval: IMcpApprovalView }>(
    `POST /mcp-approvals/${approval.id}`, { body: { approve: true } },
  );
  expect(answer.body.approval.state).toBe('declined');
  expect(s.ports.connections.forRun().some(({ name }) => name === 'calendar')).toBe(false);
});

it('keeps one decision when the platform accepted it but its reply was lost', async () => {
  const s = await connected();
  const { run, approval } = await ask(s);
  const answer = s.host.platform.answerRun.bind(s.host.platform);
  let lost = false;
  s.host.platform.answerRun = async <TResult>(...args: Parameters<typeof answer>) => {
    const result = await answer<TResult>(...args);
    if (!lost) {
      lost = true;
      throw new PlatformApiError('network', 0, 'The answer receipt was lost');
    }
    return result;
  };
  expect((await s.request(`POST /mcp-approvals/${approval.id}`, {
    body: { approve: true },
  })).status).toBe(200);
  await s.calm();
  expect(run.answered).toHaveLength(1);
  await s.until(s.world.now + 60_000);
  expect(run.answered).toHaveLength(1);
  expect(s.ports.turns.view()).toBeUndefined();
});

it('does not cite a service or mark it responsive after a declined call', async () => {
  const s = await connected();
  const { run, approval } = await ask(s);
  expect((await s.request(`POST /mcp-approvals/${approval.id}`, {
    body: { approve: false },
  })).status).toBe(200);
  await s.calm();
  expect(run.answered[0]?.toolResults[0]).toMatchObject({ approve: false });
  const items = (await s.request<{ items: IItem[] }>('GET /thread')).body.items;
  expect(items.find((item) => item.text.includes('Friday.'))?.sources).toBeUndefined();
  expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
});

it('declines a stale endpoint when an alias is deleted and then reused', async () => {
  const s = await connected();
  const { run, approval } = await ask(s);
  const before = s.ports.connections.byName('calendar');
  if (!before) throw new Error('Connection is missing');
  expect((await s.request(`DELETE /connections/${before.id}`)).status).toBe(200);
  const replacement = createConnections(s.core, s.ports, service());
  await replacement.feature.routes['POST /connections']({
    params: [], query: {}, body: { name: 'calendar', url: 'https://replacement.example/mcp' },
    session: 'session-1',
  });
  expect((await s.request(`POST /mcp-approvals/${approval.id}`, {
    body: { approve: true },
  })).status).toBe(409);
  expect(s.ports.mcpApprovals.view(approval.id)).toMatchObject({
    state: 'declined', url: 'https://calendar.example/mcp',
  });
  expect(run.answered).toHaveLength(0);
});

it('does not offer Desk changing tools when a named service is unavailable', async () => {
  const s = stage({ locale: 'en' });
  s.platform.state.script = () => [{ pause: true }];
  expect((await s.request('POST /messages', {
    body: {
      id: 'message-missing-service', text: '@calendar Add an event on Friday',
      at: new Date(s.world.now).toISOString(),
    },
  })).status).toBe(200);
  await s.calm();
  s.ports.turns.kick();
  await s.calm();
  expect([...s.platform.runs.values()]).toHaveLength(1);
  const run = [...s.platform.runs.values()][0];
  expect(run?.request.mcpServers).toBeUndefined();
  expect(run?.request.tools?.every(({ name }) => name === 'recall' || name === 'list_entries'))
    .toBe(true);
  expect(run?.request.instructions).toContain('These selected services are unavailable: "calendar"');
});

it('redacts a forgotten pending decision and does not ask for the same action again', async () => {
  const s = await connected();
  const { run, approval } = await ask(s);
  const item = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
    .find((one) => one.cards?.some((card) => card.kind === 'mcp'));
  if (!item) throw new Error('Approval message is missing');
  s.ports.thread.remove([item.pos]);
  expect(s.sql.all('SELECT arguments, state FROM mcp_approvals WHERE id = ?', approval.id))
    .toMatchObject([{ arguments: '{}', state: 'declined' }]);
  s.ports.turns.kick();
  await s.calm();
  expect(run.answered).toHaveLength(1);
  expect(run.answered[0]?.toolResults[0]).toMatchObject({ approve: false });
  expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
  expect(s.sql.all('SELECT 1 FROM mcp_approvals WHERE id = ?', approval.id)).toHaveLength(0);
  expect(s.sql.all('SELECT 1 FROM mcp_run_connections')).toHaveLength(0);
});

it('expires a waiting card when the platform ends its action', async () => {
  const s = await connected();
  const { run, approval } = await ask(s);
  s.platform.state.expired.add(run.id);
  await s.until(s.world.now + 46_000);
  expect(s.ports.mcpApprovals.view(approval.id)?.state).toBe('expired');
  expect(s.sql.all('SELECT 1 FROM mcp_run_connections WHERE run = ?', run.id)).toHaveLength(0);
});
