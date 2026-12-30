import { type ICapabilitiesView, MAX_BODY_BYTES } from '@robota-sdk/agent-platform/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OPERATOR, startWorker, standInStorage } from './stand-in.js';

describe('the address people and machines use', () => {
  const YEAR = 'max-age=31536000';

  it('sends a page or a read asked for over http to https, with its path and query', async () => {
    const { fetch } = startWorker();
    for (const [url, method] of [
      ['http://console.example/?a=1', 'GET'],
      ['http://console.example/console.js', 'HEAD'],
      ['http://api.example/v1/runs/run-12345678?wait=20', 'GET'],
    ] as const) {
      const answer = await fetch(url, { method });
      expect(answer.status).toBe(301);
      expect(answer.headers.get('location')).toBe(url.replace('http:', 'https:'));
      expect(answer.headers.get('strict-transport-security')).toBeNull();
    }
  });

  it('refuses to change anything over http, so a key or a password sent so is not used', async () => {
    const { fetch } = startWorker();
    const answer = await fetch('http://api.example/v1/projects', {
      method: 'POST',
      headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(answer.status).toBe(403);
    expect((await answer.json()).error.message).toContain('https');
    const listed = await fetch('https://api.example/v1/projects', {
      headers: { authorization: `Bearer ${OPERATOR}` },
    });
    expect((await listed.json()).projects).toEqual([]);
  });

  it('answers a HEAD as it would a GET, without the body', async () => {
    const { fetch } = startWorker();
    for (const url of [
      'https://console.example/',
      'https://api.example/healthz',
      'https://api.example/nothing',
    ]) {
      const asked = await fetch(url, { method: 'HEAD' });
      const read = await fetch(url);
      expect(asked.status).toBe(read.status);
      expect(asked.headers.get('content-type')).toBe(read.headers.get('content-type'));
      expect(await asked.text()).toBe('');
    }
    expect((await fetch('https://console.example/', { method: 'HEAD' })).status).toBe(200);
  });

  it('tells browsers to come back over https on every answer, refusals included', async () => {
    const { fetch } = startWorker();
    for (const url of [
      'https://console.example/',
      'https://api.example/healthz',
      'https://api.example/nothing',
      'https://other.example/',
    ])
      expect((await fetch(url)).headers.get('strict-transport-security')).toBe(YEAR);
    const unconfigured = startWorker({ MODELS: '' });
    const answer = await unconfigured.fetch('https://api.example/healthz');
    expect(answer.status).toBe(503);
    expect(answer.headers.get('strict-transport-security')).toBe(YEAR);
  });
});

it('states the limits of its variables in what the console offers', async () => {
  const { fetch } = startWorker({ ACCOUNT_DAILY_UNITS: '12345' });
  const page = await (await fetch('https://console.example/')).text();
  expect(page).toContain('12,345');
});

it('shows both services that run on the platform', async () => {
  const { fetch } = startWorker();
  const page = await (await fetch('https://console.example/')).text();
  expect(page).toContain('Robota Front Desk');
  expect(page).toContain('https://frontdesk.robota.io');
  expect(page).toContain('Robota Assistant');
  expect(page).toContain('https://desk.robota.io');
});

it('attests the Worker revision and executor configuration without disclosing its values', async () => {
  const read = async (overrides: Record<string, unknown> = {}) => {
    const response = await startWorker(overrides).fetch('https://api.example/readyz/executors');
    expect(response.status).toBe(200);
    return response.json() as Promise<{ version: string; configuration: string; ready: boolean }>;
  };
  const first = await read();
  expect(first).toMatchObject({ version: 'fixture-version', ready: true });
  expect(first.configuration).toMatch(/^[0-9a-f]{64}$/);
  expect((await read({ MODELS: 'another-model' })).configuration).not.toBe(first.configuration);
  expect((await read({ PROVIDER_API_KEY: 'another-provider-key' })).configuration).not.toBe(
    first.configuration,
  );
  expect(JSON.stringify(first)).not.toContain('fixture-key');
  expect((await startWorker().fetch('https://console.example/readyz/executors')).status).toBe(404);
});

const SITE = 'https://console.example';

/** The headers of a person who signed up and is signed in. */
async function signedUp({ fetch, mails }: ReturnType<typeof startWorker>) {
  const json = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  await fetch(`${SITE}/v1/accounts`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email: 'ada@example.com' }),
  });
  const token = /#\/confirm\/(\S+)/.exec(mails[0]?.text ?? '')?.[1];
  const signedIn = await fetch(`${SITE}/v1/accounts/confirm`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ token, password: 'correct horse battery' }),
  });
  const cookie = (signedIn.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { ...json, cookie };
}

it("tells a member's project of its account's day, by the limits of its variables", async () => {
  const server = startWorker({ ACCOUNT_DAILY_UNITS: '12345' });
  const { fetch } = server;
  const headers = await signedUp(server);
  const made = await fetch(`${SITE}/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'one' }),
  });
  const { id } = (await made.json()) as { id: string };
  const usage = await (await fetch(`${SITE}/v1/projects/${id}/usage`, { headers })).json();
  expect(usage).toMatchObject({ account: { dailyUnitLimit: 12_345 }, sharedUsedUp: [] });
});

const API = 'https://api.example';

it('publishes the same hosted discovery through both roles and serves the UI only to browsers', async () => {
  const { fetch } = startWorker();
  for (const path of ['/', '/console/app.js', '/console/style.css']) {
    expect((await fetch(API + path)).status).toBe(404);
    expect((await fetch(SITE + path)).status).toBe(200);
  }
  const discovery = async (origin: string) =>
    (await fetch(origin + '/v1/capabilities')).json() as Promise<ICapabilitiesView>;
  const view = await discovery(API);
  expect(await discovery(SITE)).toEqual(view);
  const run = view.capabilities.find((entry) => entry.id === 'agent.run@1');
  expect(run?.detail).toMatchObject({
    required: ['input'],
    landing: expect.any(Object),
    guide: {
      steps: expect.arrayContaining([
        expect.objectContaining({ title: 'Decide and resume each call' }),
      ]),
    },
  });
});

const operator = { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' };

async function createProject(
  server: ReturnType<typeof startWorker>,
  site: string,
  headers: Record<string, string>,
) {
  const post = async (path: string, body: object) =>
    (
      await server.fetch(`${site}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })
    ).json();
  const { id } = (await post('/v1/projects', { name: 'one' })) as { id: string };
  const { secret } = (await post(`/v1/projects/${id}/keys`, { label: 'k' })) as {
    secret: string;
  };
  return { id, headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' } };
}

it('allows only the deployment project to check each reserved executor with no forwarded credentials', async () => {
  const storage = standInStorage();
  const server = startWorker({}, storage);
  const granted = await createProject(server, API, operator);
  const other = await createProject(server, API, operator);
  const delivered: string[] = [];
  const check = (headers: Record<string, string>, fail?: string, site = API, after = 'fresh') =>
    startWorker(
      {
        CAPACITY_CHECK_PROJECT: granted.id,
        EXECUTOR: {
          delivered,
          fail,
          states: { 'executor-2': ['stopped', after], 'executor-3': ['fresh', 'fresh'] },
        },
      },
      storage,
    ).fetch(site + '/readyz/capacity', { method: 'POST', headers });
  expect((await check(other.headers)).ok).toBe(false);
  expect((await check(operator)).ok).toBe(false);
  expect((await check({})).ok).toBe(false);
  expect((await check(granted.headers, undefined, SITE)).ok).toBe(false);
  expect(delivered).toEqual([]);
  expect(await (await check(granted.headers)).json()).toEqual({
    verified: 2,
    version: 'fixture-version',
    databaseBytes: storage.sql.databaseSize,
    executors: [
      { name: 'executor-2', before: 'stopped', after: 'fresh', elapsedMs: expect.any(Number) },
      { name: 'executor-3', before: 'fresh', after: 'fresh', elapsedMs: expect.any(Number) },
    ],
  });
  expect(delivered.sort()).toEqual(['executor-2', 'executor-3']);
  expect((await check(granted.headers, 'executor-3')).status).toBe(503);
  for (const state of ['stale', 'draining', 'stopped']) {
    const failed = await check(granted.headers, undefined, API, state);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain('databaseBytes');
  }
});

async function projectHeaders(...args: Parameters<typeof createProject>) {
  return (await createProject(...args)).headers;
}

it('isolates application receipts and exposes the same UTC slices to the owning key and console', async () => {
  const server = startWorker();
  const hosted = await createProject(server, API, operator);
  const account = await signedUp(server);
  const other = await createProject(server, SITE, account);
  const post = (headers: Record<string, string>, body: object) =>
    server.fetch(API + '/v1/usage/events', { headers, method: 'POST', body: JSON.stringify(body) });
  const event = {
    id: 'eacc3123-76f4-4987-99fd-62dd083911af',
    at: '2025-12-01T23:59:59.999Z',
    service: 'email',
    action: 'letter',
    unit: 'message',
    outcome: 'accepted',
  };
  expect((await post(other.headers, event)).status).toBe(403);
  expect((await post(hosted.headers, { ...event, amount: 100 })).status).toBe(400);
  expect((await post(hosted.headers, { ...event, action: 'input' })).status).toBe(403);
  expect((await post(hosted.headers, { ...event, recipient: 'do-not-record' })).status).toBe(400);
  expect(await (await post(hosted.headers, event)).json()).toEqual({ recorded: true });
  expect(await (await post(hosted.headers, event)).json()).toEqual({ recorded: false });
  const range = '/usage/resources?from=2025-12-01&to=2025-12-01&service=email';
  const read = (headers: Record<string, string>) => server.fetch(API + '/v1' + range, { headers });
  const report = await (await read(hosted.headers)).json();
  expect(report).toMatchObject({
    rows: [{ service: 'email', quantity: 1, source: 'application', costMicroUsd: null }],
  });
  expect(await (await read(other.headers)).json()).toMatchObject({ rows: [] });
  const owned = '/v1/projects/' + hosted.id + range;
  expect(await (await server.fetch(API + owned, { headers: operator })).json()).toEqual(report);
  expect((await server.fetch(SITE + owned, { headers: account })).status).toBe(404);
  expect(
    (await server.fetch(API + '/v1' + range + '&from=2025-12-01', { headers: hosted.headers }))
      .status,
  ).toBe(400);
});

it('accepts a proof of the largest submission through the hosted API and data store', async () => {
  const server = startWorker();
  const headers = await projectHeaders(server, API, operator);
  const path = `${API}/v1/runs/run-boundary`;
  const original = JSON.stringify({
    capability: 'agent.run@1',
    request: { input: 'hello' },
  }).padEnd(MAX_BODY_BYTES);
  const proof = `{"submission":${original}}`;
  const submit = (body: string) => server.fetch(path, { method: 'PUT', headers, body });
  const retire = (body: string) =>
    server.fetch(`${path}/retire`, { method: 'POST', headers, body });
  expect((await submit(original + ' ')).status).toBe(413);
  expect((await submit(original)).status).toBe(202);
  expect((await retire(proof + ' ')).status).toBe(413);
  const response = await retire(proof);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ present: true });
});

describe('looking things up on the web', () => {
  /** What a run that asks for web is answered, with a key of a project its maker just made. */
  async function askFor(
    server: ReturnType<typeof startWorker>,
    site: string,
    headers: Record<string, string>,
    request: object,
  ) {
    const project = await projectHeaders(server, site, headers);
    const answer = await server.fetch(`${API}/v1/runs/run-12345678`, {
      method: 'PUT',
      headers: project,
      body: JSON.stringify({ capability: 'agent.run@1', request: { input: 'hi', ...request } }),
    });
    return { status: answer.status, body: await answer.json() };
  }
  const WEB = { web: { searches: 1, pages: 1 } };

  it.each([
    { host: 'no binding', env: {}, browser: false },
    { host: 'browser binding', env: { BROWSER: {} }, browser: true },
    { host: 'fixture executor', env: { BROWSER: {}, EXECUTOR_MODE: 'fixture' }, browser: false },
  ])('reports project access before a run with $host', async ({ env, browser }) => {
    const server = startWorker({ WEB_SEARCH: 'vercel-ai-gateway', ...env });
    const access = async (headers: Record<string, string>) => {
      const response = await server.fetch(`${API}/v1/project/capabilities`, { headers });
      expect(response.status).toBe(200);
      const view = (await response.json()) as ICapabilitiesView;
      return view.capabilities.find((entry) => entry.id === 'agent.run@1')?.access?.web;
    };
    const member = await projectHeaders(server, SITE, await signedUp(server));
    const denied = { allowed: false, reason: 'project_restricted' };
    expect(await access(member)).toMatchObject({
      search: denied,
      readPage: denied,
      browser: denied,
    });
    const operated = await projectHeaders(server, API, operator);
    expect(await access(operated)).toMatchObject({
      search: { allowed: true, defaultPerRun: 3, maxPerRun: 8 },
      readPage: { allowed: true, defaultPerRun: 2, maxPerRun: 5 },
      browser: browser ? { allowed: true } : { allowed: false, reason: 'deployment_disabled' },
    });
  });

  it('still fences an absent ID when the web request was refused before admission', async () => {
    const server = startWorker({ WEB_SEARCH: 'vercel-ai-gateway' });
    const headers = await projectHeaders(server, SITE, await signedUp(server));
    const path = `${API}/v1/runs/run-web-proof`;
    const submission = { capability: 'agent.run@1', request: { input: 'hello', ...WEB } };
    const put = (body: object) =>
      server.fetch(path, { method: 'PUT', headers, body: JSON.stringify(body) });
    expect((await put(submission)).status).toBe(403);
    const retired = await server.fetch(`${path}/retire`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ submission }),
    });
    expect(retired.status).toBe(200);
    expect(await retired.json()).toEqual({ present: false });
    expect((await put({ ...submission, request: { input: 'hello' } })).status).toBe(409);
  });

  it('requires one current grant from the right project for each shared lookup', async () => {
    const server = startWorker({ WEB_SEARCH: 'vercel-ai-gateway', PROJECT_WEB: '1', BROWSER: {} });
    const member = await signedUp(server);
    const { id, headers } = await createProject(server, SITE, member);
    const another = await projectHeaders(server, SITE, member);
    const profile = `${SITE}/v1/projects/${id}/connections/research`;
    const save = (projectWebConsent: boolean) =>
      server.fetch(profile, {
        method: 'PUT',
        headers: member,
        body: JSON.stringify({
          kind: 'agent-profile',
          config: { webSearch: true, readPage: true, webBrowser: true, projectWebConsent },
        }),
      });
    const submit = (run: string, fields: object, key = headers) =>
      server.fetch(`${API}/v1/runs/${run}`, {
        method: 'PUT',
        headers: key,
        body: JSON.stringify({
          capability: 'agent.run@1',
          request: { input: 'public facts', ...fields },
        }),
      });
    const access = async () => {
      const response = await server.fetch(`${API}/v1/project/capabilities`, { headers });
      expect(response.status).toBe(200);
      const view = (await response.json()) as ICapabilitiesView;
      return view.capabilities.find((entry) => entry.id === 'agent.run@1')?.access?.web;
    };
    expect((await save(false)).status).toBe(200);
    const named = { agentProfile: 'research' };
    expect((await submit('run-draft', named)).status).toBe(403);
    expect((await save(true)).status).toBe(200);
    expect(await access()).toMatchObject({
      search: { allowed: true, maxPerRun: 1 },
      readPage: { allowed: true, maxPerRun: 2 },
      browser: { allowed: true },
    });
    expect((await submit('run-other', WEB, another)).status).toBe(403);
    expect((await submit('run-excess', { web: { searches: 2 } })).status).toBe(400);
    expect(
      (await submit('run-visual', { web: { browser: true, browserVision: true } })).status,
    ).toBe(403);
    expect((await submit('run-consent', named)).status).toBe(202);
    const busy = await submit('run-direct', WEB);
    expect(busy.status).toBe(429);
    expect(await busy.json()).toMatchObject({
      error: { code: 'quota_exceeded', reason: 'project-runs' },
    });
    const cancelled = await server.fetch(`${API}/v1/runs/run-consent/cancel`, {
      method: 'POST',
      headers,
    });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled' });
    expect(
      (await submit('run-direct', { web: { searches: 1, pages: 2, browser: true } })).status,
    ).toBe(202);
    expect((await save(false)).status).toBe(200);
    expect(await access()).toMatchObject({
      search: { allowed: false },
      readPage: { allowed: false },
      browser: { allowed: false },
    });
    expect((await submit('run-withdrawn', WEB)).status).toBe(403);
  });

  it('keeps web off for members when a host has not opted in', async () => {
    const server = startWorker({ WEB_SEARCH: 'vercel-ai-gateway' });
    expect((await askFor(server, API, operator, WEB)).status).toBeLessThan(300);
    const member = await signedUp(server);
    const refused = await askFor(server, SITE, member, WEB);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: 'forbidden', reason: 'project_restricted' });
    expect((await askFor(server, SITE, member, {})).status).toBeLessThan(300);
  });

  it('is offered to nobody when nothing is set to search', async () => {
    const refused = await askFor(startWorker(), API, operator, WEB);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: 'forbidden', reason: 'deployment_disabled' });
  });
});

describe('taking the data back to an earlier time', () => {
  const DAY = 86_400_000;
  const MINUTE = 60_000;
  const NOW = Date.UTC(2026, 0, 31, 8);
  const at = (ago: number) => new Date(NOW - ago).toISOString();
  // The Worker, its stand-in and the test read this one instant.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
  afterEach(() => void vi.useRealTimers());
  const ask = (
    server: ReturnType<typeof startWorker>,
    init: { method?: string; query?: string; body?: unknown; token?: string; host?: string } = {},
  ) =>
    server.fetch(`https://${init.host ?? 'api.example'}/v1/data/recovery${init.query ?? ''}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${init.token ?? OPERATOR}` },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

  it('says which times can be restored, and changes nothing by it', async () => {
    const server = startWorker();
    const answer = await ask(server);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      environment: 'test',
      earliest: '2026-01-01T08:00:00.000Z',
      latest: '2026-01-31T07:59:00.000Z',
    });
    expect(server.restores).toEqual([]);
    expect(server.restarts()).toBe(0);
  });

  it('restores only once the environment and the time are repeated, and answers with the way back', async () => {
    const server = startWorker();
    const to = at(DAY);
    for (const confirm of [undefined, 'restore production to ' + to, 'restore test to ' + at(0)]) {
      const refused = await ask(server, { method: 'POST', body: { to, confirm } });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error.message).toContain(`restore test to ${to}`);
    }
    expect(server.restores).toEqual([]);

    const answer = await ask(server, {
      method: 'POST',
      body: { to, confirm: `restore test to ${to}` },
    });
    expect(answer.status).toBe(202);
    const { undo } = (await answer.json()) as { undo: string };
    expect(server.restores).toEqual([server.bookmarkAt(to)]);
    expect(server.restarts()).toBe(1);

    const back = await ask(server, {
      method: 'POST',
      body: { to: undo, confirm: `restore test to ${undo}` },
    });
    expect(back.status).toBe(202);
    expect(server.restores.at(-1)).toBe(undo);
  });

  it.each([
    ['earliest', at(30 * DAY)],
    ['latest', at(MINUTE)],
  ])('restores to the %s time it names', async (_which, to) => {
    const server = startWorker();
    const answer = await ask(server, {
      method: 'POST',
      body: { to, confirm: `restore test to ${to}` },
    });
    expect(answer.status).toBe(202);
    expect(server.restores).toEqual([server.bookmarkAt(to)]);
  });

  it('refuses a time out of reach, and anything that names no time', async () => {
    const server = startWorker();
    // The last minute has no mark in the log yet: a restore to it would change nothing.
    for (const to of [at(30 * DAY + 1), at(MINUTE - 1), at(-DAY), '2026-01-30', 'yesterday', '']) {
      const answer = await ask(server, {
        method: 'POST',
        body: { to, confirm: `restore test to ${to}` },
      });
      expect(answer.status).toBe(400);
    }
    expect(server.restores).toEqual([]);
  });

  it('is for an operator token on the host of machines only', async () => {
    const server = startWorker();
    const to = at(DAY);
    const body = { to, confirm: `restore test to ${to}` };
    expect(
      (await ask(server, { method: 'POST', body, token: 'sk_someone-else-0123' })).status,
    ).toBe(401);
    expect((await ask(server, { method: 'POST', body, host: 'console.example' })).status).toBe(404);
    expect(server.restores).toEqual([]);
  });
});
