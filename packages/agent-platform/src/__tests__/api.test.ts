import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PlatformApiError, PlatformClient } from '../client/client.js';
import { hmacSign } from '../kernel/ids.js';
import {
  CONSOLE_URL,
  OPERATOR,
  SESSION_SECRET,
  capturingMailer,
  linkIn,
  startHarness,
  type IHarness,
} from './helpers.js';
import { sqliteStorage } from './storages.js';
import {
  CONFIRMED_ADD,
  TEXT_ECHO,
  confirmedAddBinding,
  createGate,
  textEchoBinding,
} from './toy.js';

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
  let now: Date;
  beforeEach(async () => {
    now = new Date('2026-12-10T10:00:00.000Z');
    h = await startHarness({ capabilities: [textEchoBinding()], clock: () => now });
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

  it('requires a current project key for project discovery and preserves usage reads during suspension', async () => {
    const { project, runner, key } = await projectWithKey();
    expect(await code(anonymous().projectCapabilities())).toBe('unauthenticated');
    expect(await code(h.client.projectCapabilities())).toBe('forbidden');
    expect(await runner.projectCapabilities()).toEqual(await anonymous().capabilities());
    await h.client.suspendProject(project.id);
    await expect(runner.projectCapabilities()).rejects.toMatchObject({
      code: 'project_suspended',
      status: 403,
    });
    expect((await runner.usage()).projectId).toBe(project.id);
    await h.client.resumeProject(project.id);
    await h.client.revokeKey(project.id, key.id);
    expect(await code(runner.projectCapabilities())).toBe('unauthenticated');
  });

  it('reports the network for the active key alone, including projects without a setting', async () => {
    const { project, runner, key } = await projectWithKey();
    const other = await projectWithKey();
    expect(project).not.toHaveProperty('remoteBrowserNetwork');
    expect(await runner.remoteBrowserNetwork()).toEqual({ network: 'application' });
    expect(await code(anonymous().remoteBrowserNetwork())).toBe('unauthenticated');
    expect(await code(h.client.remoteBrowserNetwork())).toBe('forbidden');
    expect(await code(runner.setRemoteBrowserNetwork(project.id, 'web'))).toBe('forbidden');
    await h.client.setRemoteBrowserNetwork(project.id, 'origin');
    expect(await runner.remoteBrowserNetwork()).toEqual({ network: 'origin' });
    const response = await fetch(`${h.baseUrl}/v1/project/remote-browser?projectId=${project.id}`, {
      headers: { authorization: `Bearer ${other.key.secret}` },
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ network: 'application' });
    await h.client.suspendProject(project.id);
    await expect(runner.remoteBrowserNetwork()).rejects.toMatchObject({
      code: 'project_suspended',
      status: 403,
    });
    await h.client.resumeProject(project.id);
    expect(await runner.remoteBrowserNetwork()).toEqual({ network: 'origin' });
    await h.client.revokeKey(project.id, key.id);
    expect(await code(runner.remoteBrowserNetwork())).toBe('unauthenticated');
  });

  it('rejects missing, unknown and extra network settings without changing the project', async () => {
    const { project, runner } = await projectWithKey();
    await h.client.setRemoteBrowserNetwork(project.id, 'origin');
    for (const body of [{}, { network: '*' }, { network: null }, { network: 'web', hosts: [] }]) {
      const response = await fetch(`${h.baseUrl}/v1/projects/${project.id}/remote-browser`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } });
    }
    expect(await runner.remoteBrowserNetwork()).toEqual({ network: 'origin' });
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
    now = new Date('2026-12-10T10:00:01.000Z');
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

  it('enforces the daily unit limit', async () => {
    const tight = await projectWithKey({ dailyUnitLimit: 1 });
    await tight.runner.runToCompletion('run-00000007', echo('spend something'));
    expect(await code(tight.runner.putRun('run-00000008', echo('again')))).toBe('quota_exceeded');
  });

  it('tells its client which limit refused a run, and when a limit of the day starts over', async () => {
    const { runner } = await projectWithKey({ dailyUnitLimit: 1 });
    await runner.runToCompletion('run-limit-0001', echo('spend something'));
    const refused = await runner.putRun('run-limit-0002', echo('again')).catch((e: unknown) => e);
    expect(refused).toMatchObject({
      code: 'quota_exceeded',
      status: 429,
      reason: 'project-units',
      resetsAt: '2026-12-11T00:00:00.000Z',
    });
    const other = await runner.getRun('run-limit-0002').catch((e: unknown) => e);
    expect(other).toMatchObject({ code: 'not_found', reason: undefined, resetsAt: undefined });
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

  it('names the rule a run id breaks, and a field it does not know', async () => {
    const h = await startHarness();
    const project = await h.client.createProject('p');
    const caller = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    const body = { capability: TEXT_ECHO, request: { text: 'x' } };
    const rule = /8 to 64 characters: letters, digits, _ or -/;
    await expect(caller.putRun('short', body)).rejects.toThrow(rule);
    await expect(caller.putRun('run with spaces', body)).rejects.toThrow(/^runId: /);
    await expect(
      caller.putRun('run-12345678', { ...body, previousRunId: 'short' }),
    ).rejects.toThrow(rule);
    await expect(caller.putRun('run-12345678', { ...body, webhook: 'x' } as never)).rejects.toThrow(
      /^webhook: /,
    );
    await expect(h.client.createProject('q', { dailyLimit: 1 } as never)).rejects.toThrow(
      /^limits\.dailyLimit: /,
    );
    await h.close();
  });

  it('settles a failing run as failed with an error code and unknown usage', async () => {
    const { runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-0000000d', echo('fail'));
    expect(run.status).toBe('failed');
    expect(run.error).toMatchObject({ code: 'failed', reason: 'text.echo/asked' });
    expect(run.usage?.status).toBe('unknown');
  });

  it('refuses to queue when no executor can run the capability', async () => {
    const down = await startHarness({ capabilities: [textEchoBinding({ available: false })] });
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
    const gate = createGate();
    const h = await startHarness({
      capabilities: [textEchoBinding({ gate })],
      heartbeatMs: 50,
      clock: () => new Date('2026-12-10T10:00:00.000Z'),
    });
    const project = await h.client.createProject('c');
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    await runner.putRun('run-cancel-01', echo('long'));
    await gate.reached;
    await runner.cancelRun('run-cancel-01');
    const settled = await runner.waitForRun('run-cancel-01');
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
    const gate = createGate();
    const h = await startHarness({ capabilities: [textEchoBinding({ gate })] });
    const project = await h.client.createProject('c', { maxConcurrentRuns: 3 });
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    const ids = Array.from({ length: 8 }, (_, i) => `run-burst-000${i}`);
    const answers = await Promise.all(ids.map((id) => code(runner.putRun(id, echo(id)))));
    const admitted = ids.filter((_id, i) => answers[i] === 'ok');
    expect(admitted).toHaveLength(3);
    expect(answers.filter((answer) => answer === 'quota_exceeded')).toHaveLength(5);
    // A run that ends makes room for the next.
    gate.open();
    await Promise.all(admitted.map((id) => runner.waitForRun(id)));
    expect(await code(runner.putRun('run-burst-next', echo('next')))).toBe('ok');
    await h.close();
  });

  it('sweeps an abandoned run to interrupted through the gateway', async () => {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const h = await startHarness({ capabilities: [textEchoBinding()], clock: () => now });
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
  it('exposes only public account fields from a deployment authenticator', async () => {
    const { createStandaloneHost } = await import('../hosts/standalone.js');
    const account = {
      id: 'a',
      email: 'member@example.com',
      role: 'member',
      status: 'active',
      createdAt: '2026-12-07T00:00:00.000Z',
    } as const;
    const host = createStandaloneHost({
      capabilities: [textEchoBinding()],
      authenticator: {
        authenticate: async () => ({
          kind: 'account',
          account: { ...account, sessionVersion: 2, internalId: 'private' },
          admin: false,
          subject: 'account:a',
          claims: {},
        }),
      },
    });
    const get = async (path: string) =>
      (await host.fetch(new Request(`https://platform.test/v1/${path}`))).json();
    expect(((await get('session')) as { account: unknown }).account).toEqual(account);
    expect(await get('account')).toEqual(account);
  });

  it('lets an authorizer scope what an operator sees in listings', async () => {
    const { createStandaloneHost } = await import('../hosts/standalone.js');
    const { createRouteAuthorizer } = await import('../application/authorization.js');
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
  /** Mail is sent after the answer; a test that reads it first lets what was started finish. */
  const pendingMail: Promise<unknown>[] = [];
  const settleMail = () => Promise.all(pendingMail.splice(0));

  /** A browser of its own: it keeps the session cookie and sends same-origin fetch metadata. */
  function browser(h: IHarness) {
    let cookie = '';
    const doFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (cookie) headers.set('cookie', cookie);
      headers.set('sec-fetch-site', 'same-origin');
      const response = await fetch(input, { ...init, headers });
      await settleMail();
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

  it('describes access only for the project authenticated by the key, without caching the result', async () => {
    const echo = textEchoBinding({ available: false });
    const h = await startHarness({
      capabilities: [
        {
          ...echo,
          capability: {
            ...echo.capability,
            describeAccess: ({ ownerId }, available) => ({
              member: ownerId !== undefined,
              available,
            }),
          },
        },
        confirmedAddBinding(),
      ],
    });
    try {
      const member = browser(h).client;
      await member.signUp('member@example.com', PASSWORD);
      expect(await code(member.projectCapabilities())).toBe('forbidden');
      const owned = await member.createProject('owned');
      const operated = await h.client.createProject('operated');
      const key = await member.issueKey(owned.id, 'backend');
      const other = await h.client.issueKey(operated.id, 'backend');
      const client = h.client.withToken(key.secret);
      const catalogue = await client.capabilities();
      expect(catalogue.capabilities[0]).not.toHaveProperty('access');
      const scoped = await client.projectCapabilities();
      expect(scoped).toEqual({
        ...catalogue,
        capabilities: [
          { ...catalogue.capabilities[0], access: { member: true, available: false } },
          catalogue.capabilities[1],
        ],
      });
      const response = await fetch(`${h.baseUrl}/v1/project/capabilities?projectId=${owned.id}`, {
        headers: { authorization: `Bearer ${other.secret}` },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({
        capabilities: [{ access: { member: false, available: false } }, { id: CONFIRMED_ADD }],
      });
      expect(await client.capabilities()).toEqual(catalogue);
    } finally {
      await h.close();
    }
  });

  it('signs up, signs in and out, and refuses wrong passwords and duplicates', async () => {
    const h = await startHarness();
    const b = browser(h);
    expect(await b.client.session()).toEqual({
      signedIn: false,
      principal: 'anonymous',
      signIn: true,
      signUp: true,
      recovery: false,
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

  it('lets the owner choose a network for their project and hides other projects', async () => {
    const h = await startHarness({ storage: sqliteStorage() });
    try {
      const owner = browser(h).client;
      await owner.signUp('owner@example.com', PASSWORD);
      const mine = await owner.createProject('mine');
      const other = await h.client.createProject('other');
      expect(await code(owner.remoteBrowserNetwork())).toBe('forbidden');
      expect(await code(owner.setRemoteBrowserNetwork(other.id, 'web'))).toBe('not_found');
      expect(await h.client.getProject(other.id)).toEqual(other);
      for (const network of ['web', 'origin', 'application'] as const) {
        const updated = await owner.setRemoteBrowserNetwork(mine.id, network);
        expect(updated).toEqual({ ...mine, remoteBrowserNetwork: network });
        expect(await owner.getProject(mine.id)).toEqual(updated);
        expect(await owner.listProjects()).toEqual([updated]);
      }
    } finally {
      await h.close();
    }
  });

  it('keeps a member to their own projects, under member limits and the project cap', async () => {
    const h = await startHarness();
    const ada = browser(h);
    const bob = browser(h);
    await ada.client.signUp('ada@example.com', PASSWORD);
    await bob.client.signUp('bob@example.com', PASSWORD);
    const mine = await ada.client.createProject('mine', { dailyUnitLimit: 999_999 });
    expect(mine.limits).toEqual({ maxConcurrentRuns: 1, dailyUnitLimit: 1_000_000 });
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

  it('ends a session once its twelve hours have passed', async () => {
    let now = new Date('2026-12-10T10:00:00.000Z');
    const h = await startHarness({ clock: () => now });
    const ada = browser(h);
    await ada.client.signUp('ada@example.com', PASSWORD);
    now = new Date('2026-12-10T21:59:59.999Z');
    expect((await ada.client.session()).signedIn).toBe(true);
    now = new Date('2026-12-10T22:00:00.000Z');
    expect((await ada.client.session()).signedIn).toBe(false);
    expect(await code(ada.client.account())).toBe('unauthenticated');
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
    const h = await startHarness({ clock: () => new Date('2026-12-10T10:00:00.000Z') });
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
    const storage = new (await import('../adapters/storage/memory.js')).MemoryStorage();
    const shared = {
      capabilities: [textEchoBinding()],
      operatorTokens: [OPERATOR],
      sessionSecret: SESSION_SECRET,
      storage,
    };
    const people = createStandaloneHost(shared);
    const machines = createStandaloneHost({ ...shared, sessions: null });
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
      recovery: false,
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

  describe('accounts that prove their address by mail', () => {
    let now = new Date('2026-12-10T10:00:00.000Z');
    const advance = (ms: number) => (now = new Date(now.getTime() + ms));
    const reported: { error: unknown; context: string }[] = [];

    async function start(options: Parameters<typeof startHarness>[0] = {}) {
      now = new Date('2026-12-10T10:00:00.000Z');
      reported.length = 0;
      const mail = capturingMailer();
      const h = await startHarness({
        accountMail: { mailer: mail.mailer, publicUrl: CONSOLE_URL },
        clientName: 'Acme <Agents>',
        clock: () => now,
        report: (error, context) => reported.push({ error, context }),
        defer: (work) => void pendingMail.push(work),
        ...options,
      });
      return { h, ...mail, b: browser(h) };
    }
    const post = async (
      h: IHarness,
      path: string,
      body: unknown,
      headers: Record<string, string> = {},
    ) => {
      const response = await fetch(`${h.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
          ...headers,
        },
        body: JSON.stringify(body),
      });
      await settleMail();
      return response;
    };

    it('confirms an address by choosing a password from the link, and signs in only afterwards', async () => {
      const { h, b, sent } = await start();
      const answer = await b.client.signUp(' Ada@Example.com ');
      expect(answer).toMatchObject({
        signedIn: false,
        principal: 'anonymous',
        confirmationSent: true,
        recovery: true,
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: 'ada@example.com' });
      expect(sent[0]?.subject).toContain('Acme <Agents>');
      expect(sent[0]?.text).toMatch(/Choose a password/);
      // Everything interpolated into the html is escaped, and html and text say the same.
      expect(sent[0]?.html).toContain('Acme &lt;Agents&gt;');
      expect(sent[0]?.html).not.toContain('<Agents>');
      expect(sent[0]?.text).toMatch(/24 hours/);
      const { kind, token } = linkIn(sent[0]);
      expect(kind).toBe('confirm');
      expect(sent[0]?.text).toContain(`${CONSOLE_URL}/#/confirm/${token}`);
      expect(sent[0]?.html).toContain(`${CONSOLE_URL}/#/confirm/${token}`);
      expect((await h.client.listAccounts())[0]).toMatchObject({ status: 'unconfirmed' });
      // Before confirming, signing in is the ordinary wrong-password answer, whatever is tried.
      for (const password of [PASSWORD, 'x'.repeat(12)])
        expect(await code(b.client.openSession('ada@example.com', password))).toBe(
          'unauthenticated',
        );
      expect((await b.client.session()).signedIn).toBe(false);
      // A refused password does not use the link up.
      expect(await code(b.client.confirmAccount(token, 'short'))).toBe('invalid_request');
      const signedIn = await b.client.confirmAccount(token, PASSWORD);
      expect(signedIn).toMatchObject({ signedIn: true, account: { status: 'active' } });
      expect((await b.client.account()).email).toBe('ada@example.com');
      expect(await code(b.client.confirmAccount(token, 'another good password'))).toBe(
        'invalid_request',
      );
      await b.client.closeSession();
      expect((await b.client.openSession('ada@example.com', PASSWORD)).signedIn).toBe(true);
      await h.close();
    });

    it('lets a stranger prepare nothing: a password in the sign-up is refused, and repeating changes nothing', async () => {
      const { h, b, sent } = await start();
      const refused = await post(h, '/v1/accounts', {
        email: 'victim@example.com',
        password: 'the strangers password',
      });
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: { message: string } }).error.message).toBe(
        'Choose your password from the link we send',
      );
      expect(await h.client.listAccounts()).toEqual([]);
      // Two sign-ups for one address: the first link still works, and only its owner's password counts.
      await b.client.signUp('victim@example.com');
      advance(61_000);
      await b.client.signUp('victim@example.com');
      expect(sent).toHaveLength(2);
      // The second mail names the same account and version, so the first link stays good.
      expect(linkIn(sent[1]).token.split('.').slice(0, 2)).toEqual(
        linkIn(sent[0]).token.split('.').slice(0, 2),
      );
      const [only] = await h.client.listAccounts();
      expect(only).toMatchObject({ email: 'victim@example.com', status: 'unconfirmed' });
      expect(await code(b.client.openSession('victim@example.com', 'the strangers password'))).toBe(
        'unauthenticated',
      );
      await b.client.confirmAccount(linkIn(sent[0]).token, PASSWORD);
      await b.client.closeSession();
      expect(await code(b.client.openSession('victim@example.com', 'the strangers password'))).toBe(
        'unauthenticated',
      );
      expect((await b.client.openSession('victim@example.com', PASSWORD)).signedIn).toBe(true);
      await h.close();
    });

    it('keeps a confirm link from resetting and a reset link from confirming', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('ada@example.com');
      const confirm = linkIn(sent[0]).token;
      advance(61_000);
      await b.client.recoverAccount('ada@example.com');
      const reset = linkIn(sent[1]);
      expect(reset.kind).toBe('reset');
      expect(sent[1]?.text).toMatch(/1 hour/);
      expect(await code(b.client.resetPassword(confirm, 'a brand new password'))).toBe(
        'invalid_request',
      );
      expect(await code(b.client.confirmAccount(reset.token, PASSWORD))).toBe('invalid_request');
      // Neither refusal used a link up.
      expect((await b.client.confirmAccount(confirm, PASSWORD)).signedIn).toBe(true);
      await h.close();
    });

    it('refuses tampered, expired and reused links', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('ada@example.com');
      const token = linkIn(sent[0]).token;
      const [id = '', version = '', expires = '', signature = ''] = token.split('.');
      for (const bad of [
        `${id}.${Number(version) + 1}.${expires}.${signature}`,
        `${id}.${version}.${Number(expires) + 1}.${signature}`,
        `${id}.${version}.${expires}.${signature}x`,
        `${id}.${version}.${expires}`,
        'a.b.c.d',
        'x',
      ])
        expect(await code(b.client.confirmAccount(bad, PASSWORD))).toBe('invalid_request');
      const wrongSecret = `${id}.${version}.${expires}.${await hmacSign('another-secret-0123456789abcdefghij', `account-link.confirm.${id}.${version}.${expires}`)}`;
      expect(await code(b.client.confirmAccount(wrongSecret, PASSWORD))).toBe('invalid_request');
      // Its day is over at one moment, and it is good until then.
      advance(24 * 3_600_000);
      expect(await code(b.client.confirmAccount(token, PASSWORD))).toBe('invalid_request');
      advance(-1);
      const used = await b.client.confirmAccount(token, PASSWORD);
      expect(used.signedIn).toBe(true);
      expect(await code(b.client.confirmAccount(token, PASSWORD))).toBe('invalid_request');
      await h.close();
    });

    it('answers a sign-up and a recovery alike for known and unknown addresses', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('known@example.com');
      await b.client.confirmAccount(linkIn(sent[0]).token, PASSWORD);
      await b.client.closeSession();
      advance(61_000);
      sent.length = 0;
      const shape = async (response: Response) => ({
        status: response.status,
        body: await response.text(),
      });
      const known = await shape(await post(h, '/v1/accounts', { email: 'known@example.com' }));
      const unknown = await shape(await post(h, '/v1/accounts', { email: 'unknown@example.com' }));
      expect(known).toEqual(unknown);
      expect(known.status).toBe(202);
      // The known address is told it has an account; nothing changed for it.
      expect(sent.map((mail) => mail.subject)).toEqual([
        'You already have a Acme <Agents> account',
        expect.stringContaining('Confirm your email'),
      ]);
      expect(sent[0]?.text).toContain(`${CONSOLE_URL}/#/forgot`);
      expect(sent[0]?.text).toContain(`${CONSOLE_URL}/#/sign-in`);
      expect((await b.client.openSession('known@example.com', PASSWORD)).signedIn).toBe(true);
      await b.client.closeSession();
      const recoverKnown = await shape(
        await post(h, '/v1/accounts/recover', { email: 'known@example.com' }),
      );
      const recoverUnknown = await shape(
        await post(h, '/v1/accounts/recover', { email: 'nobody@example.com' }),
      );
      expect(recoverKnown).toEqual(recoverUnknown);
      expect(recoverKnown).toEqual({ status: 202, body: '{"sent":true}' });
      expect(sent.filter((mail) => mail.to === 'nobody@example.com')).toEqual([]);
      expect((await post(h, '/v1/accounts/recover', { email: 'not an address' })).status).toBe(400);
      expect((await post(h, '/v1/accounts', { email: 'not an address' })).status).toBe(400);
      await h.close();
    });

    it('lets one address claim a mail once a minute and five times a day', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('ada@example.com');
      sent.length = 0;
      advance(61_000);
      const recover = () => b.client.recoverAccount('ada@example.com');
      await recover();
      advance(59_000);
      await recover();
      expect(sent).toHaveLength(1);
      for (let i = 0; i < 3; i += 1) {
        advance(61_000);
        await recover();
      }
      expect(sent).toHaveLength(4);
      advance(61_000);
      await recover();
      expect(sent).toHaveLength(4);
      // The next UTC day starts the count again.
      advance(24 * 3_600_000);
      await recover();
      expect(sent).toHaveLength(5);
      // The ledger of claims is private to the data host.
      const listed = JSON.stringify(await h.client.listAccounts());
      expect(listed).not.toMatch(/mailClaims|claim|password/);
      expect(JSON.stringify(await h.host.accounts.list())).not.toMatch(/mailClaims/);
      const account = await h.host.accounts.get((await h.client.listAccounts())[0]?.id ?? '');
      expect(JSON.stringify(account)).not.toMatch(/mailClaims/);
      await h.close();
    });

    it('builds links from the configured address, never from the request', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('ada@example.com');
      advance(61_000);
      await post(
        h,
        '/v1/accounts/recover',
        { email: 'ada@example.com' },
        {
          host: 'evil.example',
          origin: 'https://evil.example',
          'x-forwarded-host': 'evil.example',
          'x-forwarded-proto': 'https',
        },
      );
      expect(sent).toHaveLength(2);
      for (const mail of sent) {
        expect(mail.text + mail.html).not.toMatch(/evil|127\.0\.0\.1/);
        expect(mail.text).toContain(CONSOLE_URL);
      }
      await h.close();
    });

    it('answers the same when the mailer throws, and reports it without the address or link', async () => {
      const failing = { send: async () => Promise.reject(new Error('mail service down')) };
      for (const defer of [
        undefined,
        (work: Promise<unknown>) => void work.catch(() => undefined),
      ]) {
        let told = (): void => undefined;
        const failed = new Promise<void>((resolve) => (told = resolve));
        const { h, b } = await start({
          accountMail: { mailer: failing, publicUrl: CONSOLE_URL },
          defer,
          report: (error, context) => {
            reported.push({ error, context });
            told();
          },
        });
        const answer = await b.client.signUp('ada@example.com');
        expect(answer.confirmationSent).toBe(true);
        await failed;
        expect(reported).toHaveLength(1);
        expect(reported[0]?.context).toBe('mail');
        expect(String((reported[0]?.error as Error).message)).not.toMatch(/ada@|confirm/);
        await h.close();
      }
    });

    it('never waits for the mailer, so response time says nothing about an address', async () => {
      const hung = { send: () => new Promise<void>(() => undefined) };
      for (const defer of [undefined, (work: Promise<unknown>) => void work]) {
        const { h, b } = await start({
          accountMail: { mailer: hung, publicUrl: CONSOLE_URL },
          defer,
        });
        expect((await b.client.signUp('ada@example.com')).confirmationSent).toBe(true);
        await h.close();
      }
    });

    it('keeps a stranger from using up what the owner needs to recover', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('ada@example.com');
      await b.client.confirmAccount(linkIn(sent[0]).token, PASSWORD);
      await b.client.closeSession();
      sent.length = 0;
      for (let i = 0; i < 6; i += 1) {
        advance(61_000);
        await post(h, '/v1/accounts', { email: 'ada@example.com' });
      }
      // One notice a day, however many sign-ups; the owner's recovery still gets its link.
      expect(sent.map((mail) => mail.subject)).toEqual([expect.stringContaining('already have')]);
      advance(61_000);
      await b.client.recoverAccount('ada@example.com');
      expect(linkIn(sent.at(-1)).kind).toBe('reset');
      await h.close();
    });

    it('recovers an unconfirmed address too, finishing it, and ends other sessions on a reset', async () => {
      const { h, b, sent } = await start();
      await b.client.signUp('ada@example.com');
      advance(61_000);
      await b.client.recoverAccount('ada@example.com');
      const token = linkIn(sent[1]).token;
      expect(await code(b.client.resetPassword(token, 'short'))).toBe('invalid_request');
      const signedIn = await b.client.resetPassword(token, 'a brand new password');
      expect(signedIn).toMatchObject({ signedIn: true, account: { status: 'active' } });
      expect(await code(b.client.resetPassword(token, 'yet another password'))).toBe(
        'invalid_request',
      );
      // The confirmation link was killed by the same version bump.
      expect(await code(b.client.confirmAccount(linkIn(sent[0]).token, PASSWORD))).toBe(
        'invalid_request',
      );
      await b.client.closeSession();
      expect((await b.client.openSession('ada@example.com', 'a brand new password')).signedIn).toBe(
        true,
      );
      // A later reset of an active account ends the sessions it had.
      const other = browser(h);
      await other.client.openSession('ada@example.com', 'a brand new password');
      advance(61_000);
      await b.client.recoverAccount('ada@example.com');
      await b.client.resetPassword(linkIn(sent.at(-1)).token, 'the newest password');
      expect(await code(other.client.account())).toBe('unauthenticated');
      await h.close();
    });

    it('sweeps away addresses nobody confirmed and runs past the retention', async () => {
      const { h, b } = await start({ runRetentionDays: 2 });
      await b.client.signUp('ada@example.com');
      await b.client.signUp('bob@example.com');
      const project = await h.client.createProject('kept for a while');
      const run = await h.client.runInProject(project.id, 'run-retention-1', echo('hello'));
      expect(run.status).toBe('succeeded');
      advance(3 * 86_400_000);
      expect(await h.host.sweep()).toMatchObject({ dropped: 0, droppedRuns: 1 });
      expect(await code(h.client.getProjectRun(project.id, 'run-retention-1'))).toBe('not_found');
      // The same id is a new run once the old one is gone.
      expect(
        (await h.client.runInProject(project.id, 'run-retention-1', echo('again'))).result,
      ).toEqual({ text: 'again' });
      advance(5 * 86_400_000);
      expect(await h.host.sweep()).toMatchObject({ dropped: 2 });
      expect(await h.client.listAccounts()).toEqual([]);
      await h.close();
    });

    it('offers neither mail nor recovery without it, and checks its address at assembly', async () => {
      const h = await startHarness();
      expect((await h.client.session()).recovery).toBe(false);
      expect(await code(h.client.recoverAccount('ada@example.com'))).toBe('not_found');
      expect(await code(h.client.confirmAccount('x', PASSWORD))).toBe('not_found');
      await h.close();
      const { mailer } = capturingMailer();
      for (const publicUrl of [
        'http://console.example',
        'https://console.example/?a=1',
        'https://console.example/#/x',
        'ftp://console.example',
        'not a url',
      ])
        await expect(startHarness({ accountMail: { mailer, publicUrl } })).rejects.toThrow();
      const loopback = await startHarness({
        accountMail: { mailer, publicUrl: 'http://localhost:5173/' },
      });
      expect((await loopback.client.session()).recovery).toBe(true);
      await loopback.close();
      const { createStandaloneHost } = await import('../hosts/standalone.js');
      expect(() =>
        createStandaloneHost({
          capabilities: [textEchoBinding()],
          operatorTokens: [OPERATOR],
          accountMail: { mailer, publicUrl: CONSOLE_URL },
        }),
      ).toThrow(/session secret/);
    });

    it('deletes an account with its projects, and only with the right password', async () => {
      const h = await startHarness();
      const ada = browser(h);
      const bob = browser(h);
      await ada.client.signUp('ada@example.com', PASSWORD);
      await bob.client.signUp('bob@example.com', PASSWORD);
      const mine = await ada.client.createProject('mine');
      const key = await ada.client.issueKey(mine.id, 'k');
      const theirs = await bob.client.createProject('theirs');
      expect(await code(ada.client.deleteAccount('wrong password'))).toBe('forbidden');
      expect((await ada.client.account()).email).toBe('ada@example.com');
      const gone = await ada.client.deleteAccount(PASSWORD);
      expect(gone).toMatchObject({ signedIn: false, principal: 'anonymous' });
      expect(await code(ada.client.account())).toBe('unauthenticated');
      expect(await code(ada.client.openSession('ada@example.com', PASSWORD))).toBe(
        'unauthenticated',
      );
      expect(await code(h.client.withToken(key.secret).usage())).toBe('unauthenticated');
      expect((await h.client.listProjects()).map((p) => p.id)).toEqual([theirs.id]);
      // Another member's project is not found, and not deleted.
      expect(await code(bob.client.deleteProject(mine.id))).toBe('not_found');
      expect(await bob.client.deleteProject(theirs.id)).toEqual({ removed: true });
      expect(await code(bob.client.getProject(theirs.id))).toBe('not_found');
      expect(await code(bob.client.deleteProject(theirs.id))).toBe('not_found');
      await h.close();
    });

    it('keeps the last admin, and lets an operator delete other accounts but a session not itself', async () => {
      const h = await startHarness();
      const ada = browser(h);
      const bob = browser(h);
      await ada.client.signUp('ada@example.com', PASSWORD);
      await bob.client.signUp('bob@example.com', PASSWORD);
      const [adaAccount, bobAccount] = await h.client.listAccounts();
      await h.client.setAccountRole(adaAccount?.id ?? '', 'admin');
      expect(await code(ada.client.deleteAccount(PASSWORD))).toBe('invalid_request');
      expect(await code(h.client.removeAccount(adaAccount?.id ?? ''))).toBe('invalid_request');
      expect(await code(ada.client.removeAccount(adaAccount?.id ?? ''))).toBe('invalid_request');
      expect(await code(h.client.removeAccount('a_unknownunknownun'))).toBe('not_found');
      expect(await code(bob.client.removeAccount(adaAccount?.id ?? ''))).toBe('forbidden');
      expect(await h.client.removeAccount(bobAccount?.id ?? '')).toEqual({ removed: true });
      expect((await h.client.listAccounts()).map((a) => a.email)).toEqual(['ada@example.com']);
      await h.close();
    });
  });
});
