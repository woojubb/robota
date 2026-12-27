import { afterEach, expect, it, vi } from 'vitest';

import type { IConnectionView, IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';

const USER = 'https://api.github.com/user';
const ISSUES = 'https://api.github.com/issues?filter=assigned&state=open&per_page=10';
const TOKEN = 'example-personal-access';
const registration = { name: 'issues', method: 'github-issues', token: TOKEN };

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    requests.push(url);
    if (options.redirect !== 'manual' || options.method !== 'GET' ||
        new Headers(options.headers).get('authorization') !== 'Bearer ' + TOKEN)
      return Response.json({}, { status: 401 });
    if (url === USER) return Response.json({ login: 'person' }, {
      headers: { 'content-type': 'application/vnd.github+json; charset=utf-8' },
    });
    if (url === ISSUES) return Response.json([{
      number: 17, title: 'Release notes', repository: { full_name: 'sample/project' },
      body: 'unrequested body', assignee: { email: 'unrequested address' },
    }]);
    throw new Error('Unrecognized endpoint');
  });
  return requests;
}

async function connect() {
  const requests = fixture();
  const s = stage({ locale: 'en' });
  const result = await s.request<{ connection: IConnectionView }>('POST /connections', { body: registration });
  expect(result.status).toBe(200);
  const { connection } = result.body;
  expect(connection).toMatchObject({
    method: 'github-issues', authentication: 'token', state: 'discovered', enabledTools: [],
    url: ISSUES, server: 'GitHub · person', tools: [{ name: 'list_assigned_issues', readOnly: true }],
  });
  expect(requests).toEqual([USER]);
  await s.request(`PATCH /connections/${connection.id}`, { body: { enabledTools: ['list_assigned_issues'] } });
  expect(s.ports.connections.forRun()).toEqual([]);
  return { s, requests, connection };
}

it.each([true, false])('confines approved reads to fixed issue summaries, approve = %s', async (approve) => {
  const { s, requests } = await connect();
  s.platform.state.script = () => [
    { calls: [{ name: 'personal_issues_0', arguments: {} }] },
    { output: 'Finished.' },
  ];
  await s.request('POST /messages', {
    body: { id: 'message-issues', text: '@issues open assignments', at: new Date(s.world.now).toISOString() },
  });
  await s.calm();
  const items = async () => (await s.request<{ items: IItem[] }>('GET /thread')).body.items;
  const card = (await items()).flatMap((item) => item.cards ?? []).find((item) => item.kind === 'mcp');
  if (card?.kind !== 'mcp') throw new Error('Missing approval');
  expect(card.approval).toMatchObject({ tool: 'list_assigned_issues', arguments: {}, url: ISSUES });
  expect(requests).toEqual([USER]);
  const run = [...s.platform.runs.values()][0];
  s.restart();
  const approvePath = `POST /mcp-approvals/${card.approval.id}`;
  expect((await stage().request(approvePath, { body: { approve: true } })).status).toBe(404);
  await s.request(approvePath, { body: { approve } });
  await s.calm();
  expect(requests).toEqual(approve ? [USER, ISSUES] : [USER]);
  expect(s.ports.connections.byName('issues')?.state).toBe(approve ? 'responded' : 'discovered');
  if (approve) {
    expect(run?.answered[0]?.toolResults[0]).toMatchObject({ output: expect.stringContaining('Release notes') });
    expect((await items()).find((item) => item.text === 'Finished.')?.sources)
      .toEqual([{ title: 'issues', url: ISSUES }]);
  }
  expect(JSON.stringify([run, s.world.logs, (await s.request('GET /export')).body])).not.toContain(TOKEN);
  expect(JSON.stringify(run)).not.toContain('unrequested');
});

it('refuses arbitrary endpoints or arguments and requires a token', async () => {
  const { s, requests } = await connect();
  for (const body of [
    { ...registration, url: 'https://elsewhere.example.com' },
    { name: 'other', method: 'github-issues' },
    { ...registration, method: 'anything-else' },
  ]) expect((await s.request('POST /connections', { body })).status).toBe(400);
  s.platform.state.script = () => [
    { calls: [{ name: 'personal_issues_0', arguments: { path: '/user' } }] },
    { output: 'Not sent.' },
  ];
  await s.request('POST /messages', {
    body: { id: 'message-issues', text: '@issues open assignments', at: new Date(s.world.now).toISOString() },
  });
  await s.calm();
  expect(s.ports.turns.view()).toBeUndefined();
  expect(requests).toEqual([USER]);
});

it('rotates and removes the credential without carrying over grants or accepting redirects', async () => {
  const { s, connection } = await connect();
  const path = `PUT /connections/${connection.id}/token`;
  vi.stubGlobal('fetch', async () => Response.redirect('https://elsewhere.example.com', 307));
  expect((await s.request(path, { body: { token: TOKEN } })).status).toBe(503);
  expect(s.ports.connections.byName('issues')?.enabledTools).toEqual(['list_assigned_issues']);
  const requests = fixture();
  const replaced = await s.request<{ connection: IConnectionView }>(path, { body: { token: TOKEN } });
  expect(replaced.body.connection.enabledTools).toEqual([]);
  expect(requests).toEqual([USER]);
  const result = await s.request(`DELETE /connections/${replaced.body.connection.id}`);
  expect(result.body).toEqual({ removed: true, remoteRevocation: 'unsupported' });
  expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
});
