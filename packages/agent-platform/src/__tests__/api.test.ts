import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PlatformApiError, PlatformClient } from '../client/client.js';
import { OPERATOR, startHarness, type IHarness } from './helpers.js';
import { CONFIRMED_ADD, TEXT_ECHO, confirmedAddBinding, textEchoBinding } from './toy.js';

const echo = (text: string) => ({ capability: TEXT_ECHO, request: { text } });

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlatformApiError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('gateway over the public contract', () => {
  let h: IHarness;
  beforeEach(async () => {
    h = await startHarness({ capabilities: [textEchoBinding(20)] });
  });
  afterEach(() => h.close());

  async function projectWithKey(limits?: { maxConcurrentRuns?: number; dailyUnitLimit?: number }) {
    const project = await h.client.createProject('demo', limits);
    const key = await h.client.issueKey(project.id, 'backend');
    return { project, runner: h.client.withToken(key.secret), key };
  }
  const anonymous = (): PlatformClient => new PlatformClient({ baseUrl: h.baseUrl });

  it('describes its capabilities without credentials', async () => {
    const view = await anonymous().capabilities();
    expect(view.contract).toBe('v1');
    expect(view.capabilities.map((c) => c.id)).toEqual([TEXT_ECHO]);
    expect(view.capabilities[0]).toMatchObject({
      unit: 'character',
      available: true,
      detail: { example: { text: 'hello' } },
    });
  });

  it('runs a capability and records usage in units', async () => {
    const { project, runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-00000001', echo('hello'));
    expect(run.status).toBe('succeeded');
    expect(run.result).toEqual({ text: 'hello' });
    expect(run.usage?.status).toBe('reported');
    expect(run.usage).toEqual({ units: 5, detail: { characters: 5 }, status: 'reported' });
    const usage = await h.client.projectUsage(project.id);
    expect(usage.capabilities[TEXT_ECHO]).toEqual({ units: 5, runs: 1 });
    expect((await h.client.listRuns(project.id)).runs[0]?.capability).toBe(TEXT_ECHO);
  });

  it('returns the original run for an idempotent retry and refuses a changed request', async () => {
    const { runner } = await projectWithKey();
    const first = await runner.putRun('run-00000002', echo('same'));
    const again = await runner.putRun('run-00000002', echo('same'));
    expect(again.createdAt).toBe(first.createdAt);
    expect(await code(runner.putRun('run-00000002', echo('different')))).toBe('run_conflict');
  });

  it('keeps runs private to their project', async () => {
    const a = await projectWithKey();
    const b = await projectWithKey();
    await a.runner.runToCompletion('run-00000003', echo('secret'));
    expect(await code(b.runner.getRun('run-00000003'))).toBe('not_found');
  });

  it('refuses unauthenticated, wrong-credential and revoked callers', async () => {
    const { project, runner, key } = await projectWithKey();
    expect(await code(anonymous().listProjects())).toBe('unauthenticated');
    expect(await code(runner.listProjects())).toBe('forbidden');
    expect(await code(h.client.putRun('run-00000004', echo('x')))).toBe('forbidden');
    await h.client.revokeKey(project.id, key.id);
    expect(await code(runner.putRun('run-00000004', echo('x')))).toBe('unauthenticated');
  });

  it('enforces the concurrency limit and the daily unit limit', async () => {
    const { runner } = await projectWithKey({ maxConcurrentRuns: 1 });
    await runner.putRun('run-00000005', echo('one'));
    expect(await code(runner.putRun('run-00000006', echo('two')))).toBe('quota_exceeded');
    await runner.getRun('run-00000005', 5);

    const tight = await projectWithKey({ dailyUnitLimit: 1 });
    await tight.runner.runToCompletion('run-00000007', echo('spend something'));
    expect(await code(tight.runner.putRun('run-00000008', echo('again')))).toBe('quota_exceeded');
  });

  it('refuses unknown capabilities, invalid requests and suspended projects', async () => {
    const { project, runner } = await projectWithKey();
    expect(await code(runner.putRun('run-00000009', { capability: 'nope@1', request: {} }))).toBe(
      'invalid_request',
    );
    expect(await code(runner.putRun('run-0000000a', echo('')))).toBe('invalid_request');
    expect(await code(runner.putRun('short', echo('x')))).toBe('invalid_request');
    await h.client.suspendProject(project.id);
    expect(await code(runner.putRun('run-0000000b', echo('x')))).toBe('project_suspended');
    await h.client.resumeProject(project.id);
    expect((await runner.runToCompletion('run-0000000c', echo('x'))).status).toBe('succeeded');
  });

  it('settles a failing run as failed with an error code and unknown usage', async () => {
    const { runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-0000000d', echo('fail'));
    expect(run.status).toBe('failed');
    expect(run.error).toMatchObject({ code: 'failed', reason: 'text.echo/asked' });
    expect(run.usage?.status).toBe('unknown');
  });

  it('refuses to queue when no executor can run the capability', async () => {
    const down = await startHarness({ capabilities: [textEchoBinding(0, false)] });
    const project = await down.client.createProject('x');
    const key = await down.client.issueKey(project.id, 'k');
    expect(await code(down.client.withToken(key.secret).putRun('run-0000000f', echo('x')))).toBe(
      'capability_unavailable',
    );
    await down.close();
  });
});

describe('runs that wait for their caller, in one process', () => {
  it('waits, takes the answer, finishes, and never shows the saved state', async () => {
    const h = await startHarness({ capabilities: [confirmedAddBinding()] });
    try {
      const project = await h.client.createProject('waiting');
      const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
      const asked = await runner.runToCompletion('run-one-ask01', {
        capability: CONFIRMED_ADD,
        request: { add: 4 },
      });
      expect(asked.status).toBe('requires_action');
      const raw = await fetch(`${h.baseUrl}/v1/runs/run-one-ask01`, {
        headers: { authorization: `Bearer ${(await h.client.issueKey(project.id, 'k2')).secret}` },
      });
      const body = (await raw.json()) as Record<string, unknown>;
      expect(Object.keys(body)).not.toContain('state');
      expect(Object.keys(body)).not.toContain('answer');
      await runner.answerRun('run-one-ask01', {
        actionId: asked.action?.id ?? '',
        answer: { ok: true },
      });
      expect(await runner.waitForRun('run-one-ask01')).toMatchObject({
        status: 'succeeded',
        result: { total: 4 },
      });
    } finally {
      await h.close();
    }
  });
});

describe('cancellation', () => {
  it('stops a running run at its next heartbeat and keeps no result', async () => {
    const h = await startHarness({ capabilities: [textEchoBinding(5_000)], heartbeatMs: 50 });
    const project = await h.client.createProject('c');
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    await runner.putRun('run-cancel-01', echo('long'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runner.cancelRun('run-cancel-01');
    const settled = await runner.getRun('run-cancel-01', 5);
    expect(settled.status).toBe('cancelled');
    expect(settled.result).toBeUndefined();
    // What the stopped run had already spent stays metered, so cancelling cannot dodge the daily limit.
    expect(settled.usage?.units).toBeGreaterThan(0);
    expect((await h.client.projectUsage(project.id)).capabilities[TEXT_ECHO]?.units).toBe(
      settled.usage?.units,
    );
    await h.close();
  });
});

describe('admission under concurrency and recovery through the gateway', () => {
  it('admits exactly as many concurrent runs as the project allows', async () => {
    const h = await startHarness({ capabilities: [textEchoBinding(200)] });
    const project = await h.client.createProject('c', { maxConcurrentRuns: 3 });
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    const outcomes = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => runner.putRun(`run-burst-000${i}`, echo(`n${i}`))),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(3);
    expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(5);
    await h.close();
  });

  it('sweeps an abandoned run to interrupted through the gateway', async () => {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const h = await startHarness({ capabilities: [textEchoBinding(0)], clock: () => now });
    const project = await h.client.createProject('r');
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    await runner.putRun('run-abandoned1', echo('x'));
    await runner.getRun('run-abandoned1', 5);
    // A second run is claimed by a worker that then dies: nothing heartbeats or settles it.
    await h.host.ledger.admit({
      projectId: project.id,
      runId: 'run-abandoned2',
      capability: TEXT_ECHO,
      request: { text: 'y' },
      requestDigest: 'd2',
    });
    await h.host.ledger.claim(
      { projectId: project.id, runId: 'run-abandoned2' },
      'dead-worker',
      45_000,
    );
    now = new Date(now.getTime() + 120_000);
    await h.host.sweep();
    const swept = await runner.getRun('run-abandoned2');
    expect(swept.status).toBe('failed');
    expect(swept.error?.code).toBe('interrupted');
    await h.close();
  });
});

describe('deployment-specific access', () => {
  it('lets an authorizer scope what an operator sees in listings', async () => {
    const { createStandaloneHost } = await import('../hosts/standalone.js');
    const { createRouteAuthorizer } = await import('../application/authenticator.js');
    let allowed: string[] = [];
    const host = createStandaloneHost({
      capabilities: [textEchoBinding()],
      operatorTokens: ['operator-token-for-tests'],
      authorizer: {
        authorize: (principal, access) =>
          createRouteAuthorizer(host.directory).authorize(principal, access),
        visibleProjects: async () => allowed,
      },
    });
    const call = (path: string) =>
      host.fetch(
        new Request(`http://platform.test${path}`, {
          headers: { authorization: 'Bearer operator-token-for-tests' },
        }),
      );
    const a = await host.directory.createProject('a');
    await host.directory.createProject('b');
    allowed = [a.id];
    const listed = (await (await call('/v1/projects')).json()) as { projects: { id: string }[] };
    expect(listed.projects.map((p) => p.id)).toEqual([a.id]);
  });

  it('refuses an oversized body instead of truncating it', async () => {
    const h = await startHarness();
    const response = await fetch(`${h.baseUrl}/v1/projects`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer operator-token-for-tests',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'x'.repeat(200_000) }),
    });
    expect(response.status).toBe(413);
    await h.close();
  });
});

describe('accounts, sign-in and ownership', () => {
  const PASSWORD = 'correct horse battery';

  /** A browser of its own: it keeps the session cookie and sends same-origin fetch metadata. */
  function browser(h: IHarness) {
    let cookie = '';
    const doFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (cookie) headers.set('cookie', cookie);
      headers.set('sec-fetch-site', 'same-origin');
      const response = await fetch(input, { ...init, headers });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0] ?? '';
      return response;
    }) as typeof fetch;
    return {
      client: new PlatformClient({ baseUrl: h.baseUrl, fetch: doFetch }),
      cookie: () => cookie,
      setCookie: (value: string) => (cookie = value),
    };
  }

  it('signs up, signs in and out, and refuses wrong passwords and duplicates', async () => {
    const h = await startHarness();
    const b = browser(h);
    expect(await b.client.session()).toEqual({
      signedIn: false,
      principal: 'anonymous',
      signIn: true,
      signUp: true,
    });
    const signedUp = await b.client.signUp(' Ada@Example.com ', PASSWORD);
    expect(signedUp).toMatchObject({
      signedIn: true,
      principal: 'account',
      account: { email: 'ada@example.com', role: 'member' },
    });
    expect(JSON.stringify(signedUp)).not.toMatch(/hash|salt|sessionVersion/);
    expect(await code(b.client.signUp('ada@example.com', PASSWORD))).toBe('invalid_request');
    expect(await code(b.client.signUp('not-an-email', PASSWORD))).toBe('invalid_request');
    expect(await code(b.client.signUp('short@example.com', 'short'))).toBe('invalid_request');
    await b.client.closeSession();
    expect((await b.client.session()).signedIn).toBe(false);
    expect(await code(b.client.openSession('ada@example.com', 'wrong password'))).toBe(
      'unauthenticated',
    );
    expect(await code(b.client.openSession('nobody@example.com', PASSWORD))).toBe(
      'unauthenticated',
    );
    expect((await b.client.openSession('ADA@example.com', PASSWORD)).account?.email).toBe(
      'ada@example.com',
    );
    expect((await b.client.account()).email).toBe('ada@example.com');
    await h.close();
  });

  it('keeps a member to their own projects, under member limits and the project cap', async () => {
    const h = await startHarness();
    const ada = browser(h);
    const bob = browser(h);
    await ada.client.signUp('ada@example.com', PASSWORD);
    await bob.client.signUp('bob@example.com', PASSWORD);
    const mine = await ada.client.createProject('mine', { dailyUnitLimit: 999_999 });
    expect(mine.limits).toEqual({ maxConcurrentRuns: 1, dailyUnitLimit: 20_000 });
    expect(mine.ownerId).toBe((await ada.client.account()).id);
    await ada.client.createProject('two');
    await ada.client.createProject('three');
    expect(await code(ada.client.createProject('four'))).toBe('quota_exceeded');
    expect((await ada.client.listProjects()).map((p) => p.name)).toEqual(['mine', 'two', 'three']);
    expect(await bob.client.listProjects()).toEqual([]);
    expect(await code(bob.client.getProject(mine.id))).toBe('not_found');
    expect(await code(bob.client.issueKey(mine.id, 'steal'))).toBe('not_found');
    expect(await code(ada.client.updateLimits(mine.id, { dailyUnitLimit: 1 }))).toBe('forbidden');
    expect(await code(ada.client.suspendProject(mine.id))).toBe('forbidden');
    expect(await code(ada.client.events())).toBe('forbidden');
    expect(await code(ada.client.listAccounts())).toBe('forbidden');
    const run = await ada.client.runInProject(mine.id, 'run-member-01', echo('hello'));
    expect(run.status).toBe('succeeded');
    const key = await ada.client.issueKey(mine.id, 'backend');
    expect((await h.client.withToken(key.secret).usage()).projectId).toBe(mine.id);
    await h.close();
  });

  it('makes an admin with the operator token, and an admin holds operating powers', async () => {
    const h = await startHarness();
    const ada = browser(h);
    await ada.client.signUp('ada@example.com', PASSWORD);
    const accounts = await h.client.listAccounts();
    expect(accounts.map((a) => a.email)).toEqual(['ada@example.com']);
    expect(JSON.stringify(accounts)).not.toMatch(/hash|salt/);
    await h.client.setAccountRole(accounts[0]?.id ?? '', 'admin');
    const other = await h.client.createProject('someone else');
    expect((await ada.client.session()).account?.role).toBe('admin');
    expect((await ada.client.listProjects()).map((p) => p.id)).toContain(other.id);
    expect(
      (await ada.client.updateLimits(other.id, { dailyUnitLimit: 7 })).limits.dailyUnitLimit,
    ).toBe(7);
    await h.close();
  });

  it('ends every other session when the password changes', async () => {
    const h = await startHarness();
    const laptop = browser(h);
    const phone = browser(h);
    await laptop.client.signUp('ada@example.com', PASSWORD);
    await phone.client.openSession('ada@example.com', PASSWORD);
    expect(await code(laptop.client.changePassword('wrong current', 'a new password'))).toBe(
      'forbidden',
    );
    await laptop.client.changePassword(PASSWORD, 'a new password');
    expect((await laptop.client.session()).signedIn).toBe(true);
    expect((await phone.client.session()).signedIn).toBe(false);
    expect(await code(phone.client.openSession('ada@example.com', PASSWORD))).toBe(
      'unauthenticated',
    );
    expect((await phone.client.openSession('ada@example.com', 'a new password')).signedIn).toBe(
      true,
    );
    await h.close();
  });

  it('refuses sign-up when closed, a forged session, and a cross-origin change', async () => {
    const closed = await startHarness({ signUp: false });
    const visitor = browser(closed);
    expect((await visitor.client.session()).signUp).toBe(false);
    expect(await code(visitor.client.signUp('ada@example.com', PASSWORD))).toBe('forbidden');
    // The operator still creates accounts while sign-up is closed, without signing in as them.
    const created = await closed.client.createAccount('ada@example.com', PASSWORD);
    expect(created).toMatchObject({ email: 'ada@example.com', role: 'member' });
    expect((await visitor.client.openSession('ada@example.com', PASSWORD)).signedIn).toBe(true);
    const fromElsewhere = await fetch(`${closed.baseUrl}/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ email: 'ada@example.com', password: PASSWORD }),
    });
    expect(fromElsewhere.status).toBe(403);
    await closed.close();

    const h = await startHarness();
    const ada = browser(h);
    await ada.client.signUp('ada@example.com', PASSWORD);
    const [name, value = ''] = ada.cookie().split('=');
    const [id, version, expires, signature] = value.split('.');
    for (const forged of [
      `${name}=${id}.${version}.${Number(expires) + 60_000}.${signature}`,
      `${name}=${id}.${Number(version) + 1}.${expires}.${signature}`,
      `${name}=a_someoneelse.${version}.${expires}.${signature}`,
    ]) {
      const response = await fetch(`${h.baseUrl}/v1/session`, { headers: { cookie: forged } });
      expect(await response.json()).toMatchObject({ signedIn: false });
    }
    const create = (site: string) =>
      fetch(`${h.baseUrl}/v1/projects`, {
        method: 'POST',
        headers: {
          cookie: ada.cookie(),
          'sec-fetch-site': site,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'from a page' }),
      });
    expect((await create('cross-site')).status).toBe(403);
    expect((await create('same-origin')).status).toBe(201);
    const set = (
      await fetch(`${h.baseUrl}/v1/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ email: 'ada@example.com', password: PASSWORD }),
      })
    ).headers.get('set-cookie');
    expect(set).toMatch(/HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
    await h.close();
  });

  it('runs on behalf of a project as an operator, metered and limited as the project', async () => {
    const h = await startHarness({ capabilities: [textEchoBinding(0)] });
    const project = await h.client.createProject('playground', { dailyUnitLimit: 6 });
    const run = await h.client.runInProject(project.id, 'run-operator-01', echo('hello'));
    expect(run).toMatchObject({ status: 'succeeded', result: { text: 'hello' } });
    await h.client.runInProject(project.id, 'run-operator-02', echo('more'));
    expect(await code(h.client.putProjectRun(project.id, 'run-operator-03', echo('x')))).toBe(
      'quota_exceeded',
    );
    const key = await h.client.issueKey(project.id, 'k');
    expect(
      await code(
        h.client.withToken(key.secret).putProjectRun(project.id, 'run-operator-04', echo('x')),
      ),
    ).toBe('forbidden');
    await h.close();
  });

  it('offers no sign-in and ignores session cookies on a machines-only host', async () => {
    const { createStandaloneHost } = await import('../hosts/standalone.js');
    const { SESSION_SECRET } = await import('./helpers.js');
    const storage = new (await import('../adapters/storage/memory.js')).MemoryStorage();
    const shared = {
      capabilities: [textEchoBinding()],
      operatorTokens: [OPERATOR],
      sessionSecret: SESSION_SECRET,
      storage,
    };
    const people = createStandaloneHost(shared);
    const machines = createStandaloneHost({ ...shared, sessions: null, assets: null });
    const opened = await people.fetch(
      new Request('http://console.test/v1/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: PASSWORD }),
      }),
    );
    const cookie = (opened.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toMatch(/^platform_session=/);
    const ask = (path: string, init: RequestInit = {}) =>
      machines.fetch(new Request(`http://api.test${path}`, init));
    expect(await (await ask('/v1/session', { headers: { cookie } })).json()).toEqual({
      signedIn: false,
      principal: 'anonymous',
      signIn: false,
      signUp: false,
    });
    expect((await ask('/v1/projects', { headers: { cookie } })).status).toBe(401);
    const refused = await ask('/v1/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: PASSWORD }),
    });
    expect(refused.status).toBe(404);
    expect(
      (await ask('/v1/projects', { headers: { authorization: `Bearer ${OPERATOR}` } })).status,
    ).toBe(200);
    // Operating on accounts is the operator's, on any host; signing in is only where it is offered.
    const listed = await ask('/v1/accounts', { headers: { authorization: `Bearer ${OPERATOR}` } });
    expect(((await listed.json()) as { accounts: { email: string }[] }).accounts[0]?.email).toBe(
      'ada@example.com',
    );
    expect((await ask('/')).status).toBe(404);
  });
});
