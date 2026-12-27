import { afterEach, expect, it, vi } from 'vitest';

import type { IConnectionView, IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import { clientDocument } from '../oauth-client';

const ORIGIN = 'https://calendar.example.com';
const RESOURCE = ORIGIN + '/mcp';
const FIRST = 'fixture-access-initial';
const NEXT = 'fixture-access-rotated';
const REFRESH = 'fixture-refresh-initial';
const ROTATED = 'fixture-refresh-rotated';
const START = 'POST /connections/oauth/start';
const FINISH = 'POST /connections/oauth/finish';
const target = { name: 'calendar', url: RESOURCE };
const issuer = ORIGIN + '/login';

afterEach(() => vi.unstubAllGlobals());

function service() {
  const resource = { resource: RESOURCE, authorization_servers: [issuer], scopes_supported: ['events.read'] };
  const provider = {
    issuer, token_endpoint: ORIGIN + '/token', authorization_endpoint: ORIGIN + '/authorize',
    revocation_endpoint: ORIGIN + '/revoke', code_challenge_methods_supported: ['S256'],
    response_types_supported: ['code'], authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
  const config = { reject: false, revoke: 200, refresh: true, tools: ['read'], grant: 'events.read', result: 'Friday' };
  const exchanges: URLSearchParams[] = [];
  const revoked: string[] = [];
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (options.redirect !== 'manual') throw new Error('Unexpected redirect policy');
    if (url === ORIGIN + '/.well-known/oauth-protected-resource/mcp') return Response.json(resource);
    if (url === ORIGIN + '/.well-known/oauth-authorization-server/login') return Response.json(provider);
    if (url === ORIGIN + '/token') {
      if (!(options.body instanceof URLSearchParams)) throw new Error('Expected a form');
      exchanges.push(options.body);
      const refresh = options.body.get('grant_type') === 'refresh_token';
      if (config.reject) return Response.json({ error: REFRESH }, { status: 400 });
      return Response.json({
        token_type: 'Bearer', access_token: refresh ? NEXT : FIRST, expires_in: 60,
        ...(config.refresh ? { refresh_token: refresh ? ROTATED : REFRESH } : {}), scope: config.grant,
      });
    }
    if (url === ORIGIN + '/revoke') {
      revoked.push((options.body as URLSearchParams).get('token') ?? '');
      return new Response(null, { status: config.revoke });
    }
    if (url !== RESOURCE) throw new Error('Unexpected destination');
    const auth = new Headers(options.headers).get('authorization');
    const { method, id } = JSON.parse(String(options.body)) as { method: string; id: number };
    if (!id) return new Response(null, { status: 202 });
    if (method === 'tools/call') sent.push(auth ?? '');
    const result = method === 'initialize'
      ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Calendar', version: '1' } }
      : method === 'tools/list'
        ? { tools: config.tools.map((name) => ({ name, inputSchema: { type: 'object' } })) }
        : { content: [{ type: 'text', text: config.result }] };
    return Response.json({ jsonrpc: '2.0', id, result });
  });
  return { resource, provider, config, exchanges, revoked, sent };
}

async function start() {
  const host = service();
  const s = stage({ locale: 'en' });
  const first = await s.request<{ url: string; scope: string; issuer: string }>(START, { body: target });
  expect(first.status).toBe(200);
  const redirect = new URL(first.body.url);
  const state = redirect.searchParams.get('state');
  expect(first.body).toMatchObject({ issuer, scope: 'events.read' });
  expect(redirect.origin + redirect.pathname).toBe(ORIGIN + '/authorize');
  expect(Object.fromEntries(redirect.searchParams)).toMatchObject({
    resource: RESOURCE, scope: 'events.read', code_challenge_method: 'S256',
    client_id: 'https://desk.test/oauth-client.json', redirect_uri: 'https://desk.test/app/settings',
  });
  expect(s.ports.connections.byName('calendar')).toBeUndefined();
  return { ...host, s, redirect, body: { state, code: 'fixture-one-use-code', issuer } };
}

it('redeems a one-use proof only inside the originating person and session after restart', async () => {
  const { s, redirect, body, exchanges } = await start();
  expect(clientDocument('https://desk.test')).toMatchObject({
    client_id: 'https://desk.test/oauth-client.json', redirect_uris: ['https://desk.test/app/settings'],
    token_endpoint_auth_method: 'none',
  });
  expect((await stage().request(FINISH, { body })).status).toBe(400);
  expect((await s.request(FINISH, { session: 'other', body })).status).toBe(400);
  expect(exchanges).toHaveLength(0);
  s.restart();
  const result = await s.request<{ connection: IConnectionView }>(FINISH, { body });
  expect(result.status).toBe(200);
  expect(result.body.connection).toMatchObject({
    authentication: 'oauth', state: 'discovered', issuer, scope: 'events.read', enabledTools: [],
  });
  expect((await s.request(FINISH, { body })).status).toBe(400);
  expect(exchanges).toHaveLength(1);
  const params = exchanges[0];
  expect(Object.fromEntries(params)).toMatchObject({ code: body.code, resource: RESOURCE, grant_type: 'authorization_code' });
  const proof = params.get('code_verifier') ?? '';
  expect(proof.length).toBeGreaterThanOrEqual(43);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof));
  expect(Buffer.from(digest).toString('base64url')).toBe(redirect.searchParams.get('code_challenge'));
  const visible = JSON.stringify([result, s.world.logs, await s.request('GET /connections'), await s.request('GET /export')]);
  for (const value of [FIRST, REFRESH, proof, body.code]) expect(visible).not.toContain(value);
});

it.each(['origin', 'issuer', 'resource', 'pkce', 'metadata', 'mixup'])('refuses unsafe %s discovery', async (failure) => {
  const { provider, resource } = service();
  if (failure === 'origin') provider.token_endpoint = 'https://elsewhere.example.com/token';
  if (failure === 'issuer') provider.issuer = ORIGIN;
  if (failure === 'resource') resource.resource = ORIGIN + '/other';
  if (failure === 'pkce') provider.code_challenge_methods_supported = ['plain'];
  if (failure === 'metadata') provider.client_id_metadata_document_supported = false;
  if (failure === 'mixup') provider.authorization_response_iss_parameter_supported = false;
  const s = stage();
  expect((await s.request(START, { body: target })).status).toBe(503);
  expect(s.sql.all('SELECT * FROM connection_logins')).toEqual([]);
});

it.each(['expired', 'cancelled', 'wrong-issuer', 'session-ended', 'denied', 'scope', 'catalog'])(
  'never saves a partially authorized service when %s', async (failure) => {
    const { s, body, config, revoked, exchanges } = await start();
    if (failure === 'expired') await s.until(s.world.now + 11 * 60_000);
    if (failure === 'cancelled') body.code = '';
    if (failure === 'session-ended') s.person.sessionEnded('session-1');
    if (failure === 'wrong-issuer') body.issuer = ORIGIN + '/other';
    if (failure === 'denied') config.reject = true;
    if (failure === 'scope') config.grant = 'events.read events.send';
    if (failure === 'catalog') config.tools = [];
    expect((await s.request(FINISH, { body })).status).not.toBe(200);
    expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
    expect(s.sql.all('SELECT * FROM connection_logins')).toEqual([]);
    expect(s.ports.connections.byName('calendar')).toBeUndefined();
    expect(JSON.stringify(s.world.logs)).not.toContain(REFRESH);
    if (failure === 'catalog') expect(revoked).toEqual([FIRST, REFRESH]);
    if (!['denied', 'catalog', 'scope'].includes(failure)) expect(exchanges).toHaveLength(0);
  },
);

it('keeps distinct OAuth tool names that would coincide on the platform', async () => {
  const { s, body, config } = await start();
  config.tools = ['list\u{1f4c5}events', 'list__events'];
  const result = await s.request<{ connection: IConnectionView }>(FINISH, { body });
  expect(result.status).toBe(200);
  expect(result.body.connection.tools.map(({ name }) => name)).toEqual(config.tools);
  expect(s.ports.connections.forRun()).toEqual([]);
});

it.each([true, false])('refreshes only for an approved call and reports remote revocation, refresh = %s', async (ok) => {
  const { s, body, config, sent, exchanges, revoked } = await start();
  const result = await s.request<{ connection: IConnectionView }>(FINISH, { body });
  const { id } = result.body.connection;
  await s.request(`PATCH /connections/${id}`, { body: { enabledTools: ['read'] } });
  await s.until(s.world.now + 61_000);
  s.restart();
  config.reject = !ok;
  s.platform.state.script = () => [
    { calls: [{ name: 'personal_calendar_0', arguments: {} }] }, { output: 'Calendar answer' },
  ];
  await s.request('POST /messages', {
    body: { id: 'message-calendar', text: '@calendar Friday', at: new Date(s.world.now).toISOString() },
  });
  await s.calm();
  const run = [...s.platform.runs.values()][0];
  const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
    .flatMap((item) => item.cards ?? []).find((item) => item.kind === 'mcp');
  if (card?.kind !== 'mcp') throw new Error('Missing approval');
  expect(exchanges).toHaveLength(1);
  await s.request(`POST /mcp-approvals/${card.approval.id}`, { body: { approve: true } });
  await s.calm();
  expect(exchanges).toHaveLength(2);
  expect(exchanges[1]?.get('refresh_token')).toBe(REFRESH);
  expect(sent).toEqual(ok ? ['Bearer ' + NEXT] : []);
  expect(s.ports.connections.byName('calendar')).toMatchObject({
    state: ok ? 'responded' : 'discovered', needsSignIn: !ok,
  });
  for (const secret of [FIRST, NEXT, REFRESH, ROTATED])
    expect(JSON.stringify([run, s.world.logs, (await s.request('GET /export')).body])).not.toContain(secret);
  config.revoke = ok ? 200 : 503;
  const removed = await s.request(`DELETE /connections/${id}`);
  expect(removed.body).toEqual({ removed: true, remoteRevocation: ok ? 'confirmed' : 'unconfirmed' });
  expect(revoked).toEqual(ok ? [NEXT, ROTATED] : [FIRST, REFRESH]);
  expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
});

it.each(['pending', 'lost before restart'])('never confirms revocation of a stale grant when refresh is %s', async (state) => {
  const { s, body, config, revoked, exchanges } = await start();
  const { body: { connection } } = await s.request<{ connection: IConnectionView }>(FINISH, { body });
  await s.until(s.world.now + 61_000);
  let resume!: () => void;
  const held = new Promise<void>((resolve) => { resume = resolve; });
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const reply = await fetch(url, init);
    if (url === ORIGIN + '/token') {
      if (state === 'lost before restart') throw new Error('Lost reply');
      await held;
    }
    return reply;
  });
  const access = s.ports.connections.access(connection.id);
  expect(exchanges).toHaveLength(2);
  if (state === 'lost before restart') {
    expect(await access).toBeUndefined();
    s.restart();
  }
  const removed = await s.request(`DELETE /connections/${connection.id}`);
  expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
  expect(revoked).toEqual([FIRST, REFRESH]);
  config.revoke = 503;
  resume();
  expect(await access).toBeUndefined();
  if (state === 'pending') expect(revoked).toEqual([FIRST, REFRESH, NEXT, ROTATED]);
  expect(s.ports.connections.byName('calendar')).toBeUndefined();
  expect(removed.body).toEqual({ removed: true, remoteRevocation: 'unconfirmed' });
});

it('rejects a service result that reflects the refresh credential', async () => {
  const { s, body, config } = await start();
  const { body: { connection } } = await s.request<{ connection: IConnectionView }>(FINISH, { body });
  await s.request(`PATCH /connections/${connection.id}`, { body: { enabledTools: ['read'] } });
  config.result = REFRESH;
  s.platform.state.script = () => [
    { calls: [{ name: 'personal_calendar_0', arguments: {} }] }, { output: 'Answer' },
  ];
  await s.request('POST /messages', {
    body: { id: 'message-reflection', text: '@calendar Friday', at: new Date(s.world.now).toISOString() },
  });
  await s.calm();
  const run = [...s.platform.runs.values()][0];
  const card = (await s.request<{ items: IItem[] }>('GET /thread')).body.items
    .flatMap((item) => item.cards ?? []).find((item) => item.kind === 'mcp');
  if (card?.kind !== 'mcp') throw new Error('Missing approval');
  await s.request(`POST /mcp-approvals/${card.approval.id}`, { body: { approve: true } });
  await s.calm();
  expect(JSON.stringify([run?.answered, s.world.logs, await s.request('GET /export')]).includes(REFRESH)).toBe(false);
  expect(s.ports.connections.byName('calendar')?.state).toBe('discovered');
});

it('does not reissue a refresh after a restart or keep a grant after leaving', async () => {
  const { s, body, exchanges } = await start();
  const { body: { connection } } = await s.request<{ connection: IConnectionView }>(FINISH, { body });
  await s.until(s.world.now + 61_000);
  const calls = [s.ports.connections.access(connection.id), s.ports.connections.access(connection.id)];
  s.restart();
  expect(await s.ports.connections.access(connection.id)).toBeUndefined();
  await s.person.leave();
  await Promise.all(calls);
  expect(exchanges).toHaveLength(2);
  expect(s.sql.all('SELECT * FROM connection_credentials')).toEqual([]);
  expect(s.sql.all('SELECT * FROM connection_logins')).toEqual([]);
});
