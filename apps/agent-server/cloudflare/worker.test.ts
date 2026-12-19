import { describe, expect, it } from 'vitest';

import { OPERATOR, startWorker } from './stand-in.js';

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
  expect(page).toContain('together up to 12,345');
});

it("tells a member's project of its account's day, by the limits of its variables", async () => {
  const { fetch, mails } = startWorker({ ACCOUNT_DAILY_UNITS: '12345' });
  const site = 'https://console.example';
  const json = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  await fetch(`${site}/v1/accounts`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email: 'ada@example.com' }),
  });
  const token = /#\/confirm\/(\S+)/.exec(mails[0]?.text ?? '')?.[1];
  const signedIn = await fetch(`${site}/v1/accounts/confirm`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ token, password: 'correct horse battery' }),
  });
  const headers = {
    ...json,
    cookie: (signedIn.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
  };
  const made = await fetch(`${site}/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'one' }),
  });
  const { id } = (await made.json()) as { id: string };
  const usage = await (await fetch(`${site}/v1/projects/${id}/usage`, { headers })).json();
  expect(usage).toMatchObject({ account: { dailyUnitLimit: 12_345 }, sharedUsedUp: [] });
});

describe('taking the data back to an earlier time', () => {
  const DAY = 86_400_000;
  const MINUTE = 60_000;
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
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
    const told = (await answer.json()) as { environment: string; earliest: string; latest: string };
    expect(told.environment).toBe('test');
    expect(Date.now() - Date.parse(told.earliest)).toBeLessThan(30 * DAY + MINUTE);
    expect(Date.now() - Date.parse(told.latest)).toBeGreaterThanOrEqual(MINUTE);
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

  it('refuses a time out of reach, and anything that names no time', async () => {
    const server = startWorker();
    // The last minute has no mark in the log yet: a restore to it would change nothing.
    for (const to of [at(31 * DAY), at(-DAY), at(5_000), '2026-12-19', 'yesterday', '']) {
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
