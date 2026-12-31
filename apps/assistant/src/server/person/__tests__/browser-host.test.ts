import { describe, expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';
import { CHECK_ADDRESS } from '../../directory/people';
import type { IEnv } from '../../env';
import { createLosing } from '../../turns/__tests__/losing';
import { createHost } from '../host';

const grant = 's'.repeat(43);
const body = { browserHost: 'test' };
const select = (s: ReturnType<typeof stage>) => s.request('PATCH /profile', { body });

function person(endUser: string, users: string, email = 'person@example.org', access = grant, audience?: string) {
  const env = {
    PLATFORM_URL: 'https://platform.test',
    PLATFORM_KEY: 'key',
    PUBLIC_URL: 'https://desk.test',
    TEST_BROWSER_ACCESS: access,
    TEST_BROWSER_USERS: users,
    TEST_BROWSER_AUDIENCE: audience,
  } as IEnv;
  const host = createHost(env, () => ({ person: 'object', endUser }), () => undefined);
  const s = stage({ opened: false, host: { testBrowserAllowed: (email) => host.testBrowserAllowed?.(email) === true } });
  s.person.open({ email, locale: 'en', zone: 'UTC' });
  return s;
}

describe('where public web pages render', () => {
  it('offers every signed-in person a choice without changing any saved preference', async () => {
    const a = person('first', 'delivery-check', 'first@example.org', grant, 'signed-in');
    const b = person('second', '', 'second@example.org', grant, 'signed-in');
    const initial = { browserHost: 'managed', testBrowserAllowed: true };
    expect((await a.request('GET /start')).body).toMatchObject({ profile: initial });
    expect((await select(a)).status).toBe(200);
    a.restart();
    expect(a.ports.profile.get()).toMatchObject({ ...body, testBrowserAllowed: true });
    expect((await b.request('GET /start')).body).toMatchObject({ profile: initial });
    const input = { words: 'Open https://example.org', searches: 1 };
    expect(a.ports.agent.compose(input).request.web?.browserHost).toBe('test');
    expect(b.ports.agent.compose(input).request.web).not.toHaveProperty('browserHost');
    expect((await select(b)).status).toBe(200);
    expect((await a.request('PATCH /profile', { body: { browserHost: 'managed' } })).status).toBe(200);
    expect(b.ports.profile.get().browserHost).toBe('test');
  });

  it.each([
    ['blank identity', ' ', grant, 'signed-in'],
    ['absent grant', 'member', '', 'signed-in'],
    ['invalid grant', 'member', ' '.repeat(43), 'signed-in'],
    ['unknown audience', 'member', grant, '*'],
    ['disabled audience', 'member', grant, 'off'],
  ])('refuses test selection with %s even if previously listed', async (_name, id, access, audience) => {
    const s = person(id, 'member', undefined, access, audience);
    expect((await select(s)).status).toBe(403);
    expect(s.ports.profile.get().browserHost).toBe('managed');
  });

  it('upgrades a signed-in person with managed browsing and keeps their settings', async () => {
    const s = stage();
    await s.request('PATCH /profile', { body: { callMe: 'Mina' } });
    s.sql.run('ALTER TABLE profile DROP COLUMN browser_host');
    s.sql.run("UPDATE steps SET done = 1 WHERE part = 'profile'");
    s.restart();
    expect((await s.request('GET /start')).body).toMatchObject({
      profile: { callMe: 'Mina', browserHost: 'managed', testBrowserAllowed: false },
    });
    expect((await select(s)).status).toBe(403);
  });

  it('keeps two accounts separate across restarts and treats every choice as user-only', async () => {
    const users = ' id-1, id-3 ';
    const a = person('id-1', users);
    const b = person('id-2', users);
    expect((await select(a)).status).toBe(200);
    a.restart();
    const start = await a.request('GET /start');
    expect(start.body).toMatchObject({ profile: { ...body, testBrowserAllowed: true } });
    expect(JSON.stringify(start.body)).not.toContain('id-3');
    expect(JSON.stringify(start.body)).not.toContain(grant);
    expect((await select(b)).status).toBe(403);
    expect((await b.request('PATCH /profile', { body: { ...body, testBrowserAllowed: true } })).status).toBe(400);
    expect(b.ports.profile.get().browserHost).toBe('managed');
    for (const browserHost of ['https://example.org', 'TEST', '', false, null, {}]) {
      expect((await a.request('PATCH /profile', { body: { browserHost, callMe: 'A' } })).status).toBe(400);
    }
    expect(a.ports.profile.get().callMe).toBeUndefined();
    expect(a.ports.profile.get().browserHost).toBe('test');
  });

  it('accepts only the directory’s reserved check account for the delivery entry', async () => {
    const check = person('id-2', 'delivery-check', CHECK_ADDRESS);
    expect((await select(check)).status).toBe(200);
    const ordinary = person('id-2', 'delivery-check');
    expect((await ordinary.request('PATCH /profile', {
      body: { ...body, email: CHECK_ADDRESS },
    })).status).toBe(403);
    expect((await select(person('delivery-check', 'delivery-check'))).status).toBe(403);
  });

  it.each([
    ['blank id', '', ' ,  ', grant],
    ['wildcard', 'id-2', '*', grant],
    ['substring', 'id-2', 'id-20', grant],
    ['wrong case', 'id-2', 'ID-2', grant],
    ['no grant', 'id-2', 'id-2', ''],
    ['malformed grant', 'id-2', 'id-2', ' '.repeat(43)],
  ])('does not offer a test host for %s', async (_name, id, users, access) => {
    expect((await select(person(id, users, undefined, access))).status).toBe(403);
  });

  it('pins browser actions to direct chat and removes them if access is revoked', async () => {
    let allowed = true;
    const s = stage({ host: { testBrowserAllowed: () => allowed } });
    const ask = (words = 'Click the button on https://example.org', searches = 1) =>
      s.ports.agent.compose({ words, searches }).request;
    expect(ask().web?.browser).toBe(true);
    expect(ask().web).not.toHaveProperty('browserHost');
    expect((await select(s)).status).toBe(200);
    expect(ask().web).toMatchObject({ browserHost: 'test', browser: true, browserVision: true });
    expect(ask('@service compare the results').web).not.toHaveProperty('browserHost');
    expect(ask('Hello', 0)).not.toHaveProperty('web');
    const scheduled = s.ports.agent.compose({
      words: '', searches: 1,
      own: { title: 'check', occurrence: 'one', kind: 'look', tellAt: s.world.now },
    });
    expect(scheduled.request.web).not.toHaveProperty('browserHost');
    allowed = false;
    s.restart();
    expect(s.ports.profile.get()).toMatchObject({ ...body, testBrowserAllowed: false });
    expect((await select(s)).status).toBe(403);
    const revoked = ask();
    expect(revoked.web).toMatchObject({ searches: 1 });
    for (const key of ['browserHost', 'browser', 'browserVision', 'compareClick'])
      expect(revoked.web).not.toHaveProperty(key);
    expect(revoked.instructions).not.toContain('browser_open');
    expect((await s.request('PATCH /profile', { body: { browserHost: 'managed' } })).status).toBe(200);
    expect(ask().web?.browser).toBe(true);
    expect(ask().web).not.toHaveProperty('browserHost');
  });

  it.each([
    ['a preference change', true],
    ['revocation', false],
  ] as const)('recovers a lost submission after %s without switching the pending run to production', async (_, retain) => {
    let allowed = true;
    const s = stage({ host: { testBrowserAllowed: () => allowed } });
    await select(s);
    const losing = createLosing();
    const lost = losing.at(() => true, false);
    const { platform } = s.host;
    const put = platform.putRun.bind(platform);
    const attempts: string[] = [];
    platform.putRun = (id, payload) => {
      attempts.push(id);
      return losing.through('submit', () => put(id, payload));
    };
    s.platform.state.script = () => [{ pause: true }, { output: 'Done.' }];
    await s.request('POST /messages', {
      body: { id: 'first-ask', text: 'Open https://example.org', at: new Date(s.world.now).toISOString() },
    });
    await lost;
    s.restart();
    if (retain) await s.request('PATCH /profile', { body: { browserHost: 'managed' } });
    else allowed = false;
    s.world.now += 1_000;
    s.ports.turns.kick();
    await s.calm();
    expect(attempts).toHaveLength(2);
    const [run] = s.platform.runs.values();
    expect(run?.request.web?.searches).toBeGreaterThan(0);
    if (retain) {
      expect(attempts[1]).toEqual(attempts[0]);
      expect(run?.request.web).toMatchObject({ browser: true, browserHost: 'test' });
    } else {
      expect(attempts[1]).not.toEqual(attempts[0]);
      expect(run?.request.web).not.toHaveProperty('browser');
      expect(run?.request.web).not.toHaveProperty('browserHost');
    }
  });
});
