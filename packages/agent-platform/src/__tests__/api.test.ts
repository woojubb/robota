import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PlatformApiError, PlatformClient } from '../client/client.js';
import { startHarness, type IHarness } from './helpers.js';
import { TEXT_ECHO, textEchoBinding } from './toy.js';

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
    const { routeAuthorizer } = await import('../application/authenticator.js');
    let allowed: string[] = [];
    const host = createStandaloneHost({
      capabilities: [textEchoBinding()],
      operatorTokens: ['operator-token-for-tests'],
      authorizer: { authorize: routeAuthorizer.authorize, visibleProjects: async () => allowed },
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

describe('browser sign-in and operator runs', () => {
  const OPERATOR = 'operator-token-for-tests';

  async function signIn(h: IHarness): Promise<string> {
    const response = await fetch(`${h.baseUrl}/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: OPERATOR }),
    });
    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    expect(setCookie).not.toMatch(/Secure/);
    return setCookie.split(';')[0] ?? '';
  }

  it('opens a session with an operator token and refuses anything else', async () => {
    const h = await startHarness();
    const anonymous = new PlatformClient({ baseUrl: h.baseUrl });
    expect(await anonymous.session()).toEqual({
      signedIn: false,
      principal: 'anonymous',
      signIn: true,
    });
    expect(await code(anonymous.openSession('not-the-operator-token'))).toBe('unauthenticated');
    const cookie = await signIn(h);
    const session = await fetch(`${h.baseUrl}/v1/session`, { headers: { cookie } });
    expect(await session.json()).toMatchObject({ signedIn: true, principal: 'operator' });
    const projects = await fetch(`${h.baseUrl}/v1/projects`, { headers: { cookie } });
    expect(projects.status).toBe(200);
    await h.close();
  });

  it('lets a session change state only from its own origin', async () => {
    const h = await startHarness();
    const cookie = await signIn(h);
    const create = (origin: string) =>
      fetch(`${h.baseUrl}/v1/projects`, {
        method: 'POST',
        headers: { cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'from a page' }),
      });
    expect((await create('https://elsewhere.example')).status).toBe(403);
    expect((await create(new URL(h.baseUrl).origin)).status).toBe(201);
    // Behind a proxy that rewrites scheme or host, the browser's fetch metadata still proves the origin.
    const viaProxy = (site: string) =>
      fetch(`${h.baseUrl}/v1/projects`, {
        method: 'POST',
        headers: {
          cookie,
          origin: 'https://public.example',
          'sec-fetch-site': site,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'behind a proxy' }),
      });
    expect((await viaProxy('same-origin')).status).toBe(201);
    expect((await viaProxy('cross-site')).status).toBe(403);
    await h.close();
  });

  it('marks the cookie Secure when the browser is on https behind a proxy', async () => {
    const h = await startHarness();
    const response = await fetch(`${h.baseUrl}/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ token: OPERATOR }),
    });
    expect(response.headers.get('set-cookie')).toMatch(/; Secure/);
    await h.close();
  });

  it('treats an expired or tampered session as signed out', async () => {
    const h = await startHarness();
    const cookie = await signIn(h);
    const [name, value = ''] = cookie.split('=');
    const [, signature] = value.split('.');
    for (const forged of [
      `${name}=1.${signature}`,
      `${name}=${Date.now() + 60_000}.${signature}`,
    ]) {
      const response = await fetch(`${h.baseUrl}/v1/session`, { headers: { cookie: forged } });
      expect(await response.json()).toMatchObject({ signedIn: false });
    }
    const closed = await fetch(`${h.baseUrl}/v1/session`, {
      method: 'DELETE',
      headers: { cookie, origin: new URL(h.baseUrl).origin },
    });
    expect(closed.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    await h.close();
  });

  it('runs on behalf of a project, metered and limited as the project', async () => {
    const h = await startHarness({ capabilities: [textEchoBinding(0)] });
    const project = await h.client.createProject('playground', { dailyUnitLimit: 6 });
    const run = await h.client.runInProject(project.id, 'run-operator-01', echo('hello'));
    expect(run).toMatchObject({ status: 'succeeded', result: { text: 'hello' } });
    expect((await h.client.projectUsage(project.id)).capabilities[TEXT_ECHO]).toEqual({
      units: 5,
      runs: 1,
    });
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
    expect(await code(h.client.getProjectRun('p_missing', 'run-operator-01'))).toBe('not_found');
    await h.close();
  });

  it('offers no sign-in and ignores session cookies on a machines-only host', async () => {
    const { createStandaloneHost } = await import('../hosts/standalone.js');
    const shared = { capabilities: [textEchoBinding()], operatorTokens: [OPERATOR] };
    const browser = createStandaloneHost(shared);
    const machines = createStandaloneHost({ ...shared, sessions: null, assets: null });
    const opened = await browser.fetch(
      new Request('http://console.test/v1/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: OPERATOR }),
      }),
    );
    const cookie = (opened.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const ask = (path: string, init: RequestInit = {}) =>
      machines.fetch(new Request(`http://api.test${path}`, init));
    expect(await (await ask('/v1/session', { headers: { cookie } })).json()).toEqual({
      signedIn: false,
      principal: 'anonymous',
      signIn: false,
    });
    expect((await ask('/v1/projects', { headers: { cookie } })).status).toBe(401);
    const refused = await ask('/v1/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: OPERATOR }),
    });
    expect(refused.status).toBe(404);
    expect(
      (await ask('/v1/projects', { headers: { authorization: `Bearer ${OPERATOR}` } })).status,
    ).toBe(200);
    expect((await ask('/')).status).toBe(404);
  });
});
