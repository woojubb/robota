import { createPushKeys } from '@robota-sdk/service-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TEMPORARY_SEARCH_TERMS } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import { readStopToken } from '../../api/stop-tokens';
import { CHECK_ADDRESS } from '../../directory/people';
import type { IEnv } from '../../env';
import { createAlarm, createHost } from '../host';

const SECRET = 's'.repeat(32);
const owner = { person: 'object-name', endUser: 'end-user' };

function setting(directory: Record<string, (...input: never[]) => unknown> = {}) {
  const mails: Record<string, unknown>[] = [];
  const state = { refuse: undefined as string | undefined, logs: [] as string[] };
  const env = {
    DIRECTORY: { idFromName: (name: string) => name, get: () => directory },
    POST: {
      send: (mail: Record<string, unknown>) => {
        if (state.refuse)
          return Promise.reject(
            Object.assign(new Error(`to ${mail['to']}`), { code: state.refuse }),
          );
        mails.push(mail);
        return Promise.resolve({ messageId: '1' });
      },
    },
    SESSION_SECRET: SECRET,
    PUBLIC_URL: 'https://desk.test',
    POST_FROM: 'desk@post.test',
    PLATFORM_URL: 'https://platform.test',
    PLATFORM_KEY: 'key',
  } as unknown as IEnv;
  const log = (event: string, detail: object) =>
    void state.logs.push(`${event} ${JSON.stringify(detail)}`);
  return { host: createHost(env, () => owner, log), env, mails, state };
}

afterEach(() => vi.unstubAllGlobals());

describe('the separate temporary search', () => {
  const route = 'POST /temporary-search';
  const body = { query: 'parks', terms: TEMPORARY_SEARCH_TERMS };
  const key = { BRAVE_SEARCH_KEY: 'fixture' };

  function open(options: Partial<IEnv>) {
    const take = vi.fn(async () => true);
    const { env } = setting({ take });
    const send = vi.fn(async () => Response.json({ web: { results: [] } }));
    vi.stubGlobal('fetch', send);
    const host = createHost(
      { ...env, ...options },
      () => owner,
      () => undefined,
    );
    return { ...stage({ host }), take, send };
  }

  it.each([
    ['no configuration', {}],
    ['only a key', key],
    ['only the switch', { TEMPORARY_SEARCH: '1' }],
    ['a blank key', { TEMPORARY_SEARCH: '1', BRAVE_SEARCH_KEY: '  ' }],
    ['an explicit off switch', { TEMPORARY_SEARCH: '0', ...key }],
    ['another truthy value', { TEMPORARY_SEARCH: 'true', ...key }],
  ] as const)('hides the viewer and refuses a stale page with %s', async (_, options) => {
    const { request, core, take, send } = open(options);
    expect((await request('GET /start')).body).not.toHaveProperty('temporarySearch');
    expect(await request(route, { body })).toMatchObject({
      status: 503,
      body: { error: { code: 'unavailable' } },
    });
    expect(core.today('temporarySearches')).toBe(0);
    expect(take).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('allows a configured host to opt in and still requires consent before counting a search', async () => {
    const { request, core, take, send } = open({ TEMPORARY_SEARCH: '1', ...key });
    expect((await request('GET /start')).body).toHaveProperty('temporarySearch', true);
    expect((await request(route, { body: { query: body.query } })).status).toBe(400);
    expect(take).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(await request(route, { body })).toEqual({ status: 200, body: { results: [] } });
    expect(core.today('temporarySearches')).toBe(1);
    expect(take).toHaveBeenCalledExactlyOnceWith('temporarySearches');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('the world of an object', () => {
  it('reports app observations with its project key and no person identifiers', async () => {
    const sent: { url: string; method: string; auth: string | null; body: unknown }[] = [];
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
      sent.push({
        url: url.toString(),
        method: String(init.method),
        auth: new Headers(init.headers).get('authorization'),
        body: JSON.parse(String(init.body)) as unknown,
      });
      return Promise.resolve(Response.json({ recorded: true }));
    });
    const { host } = setting();
    const s = stage({ host });
    s.core.change(() => s.ports.usage.trigger());
    await s.until(s.world.now);
    expect(sent).toEqual([
      {
        url: 'https://platform.test/v1/usage/events',
        method: 'POST',
        auth: 'Bearer key',
        body: {
          id: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
          ) as string,
          at: new Date(s.world.now).toISOString(),
          service: 'scheduler',
          action: 'trigger',
          unit: 'occurrence',
          outcome: 'triggered',
        },
      },
    ]);
    expect(s.world.alarm).toBeNull();
  });

  it('knows its person by two ids, and nobody before anybody signed in', () => {
    const { host, env } = setting();
    expect([host.person(), host.endUser()]).toEqual(['object-name', 'end-user']);
    const empty = createHost(
      env,
      () => undefined,
      () => undefined,
    );
    expect([empty.person(), empty.endUser()]).toEqual(['', '']);
  });

  it('checks the session digest against this object before issuing a private viewer', async () => {
    const getSession = vi.fn(async (session: string) =>
      session === 'expired' ? undefined : { userId: session === 'owner' ? owner.person : 'other' },
    );
    const { host } = setting({ getSession });
    expect(await host.sessionCurrent?.('owner')).toBe(true);
    expect(await host.sessionCurrent?.('other')).toBe(false);
    expect(await host.sessionCurrent?.('expired')).toBe(false);
    expect(getSession).toHaveBeenCalledWith('owner', expect.any(Number));
  });

  it('asks the directory for addresses by their digest, however they are written', async () => {
    const asked: string[] = [];
    const { host } = setting({
      stopped: (address: string) => {
        asked.push(address);
        return Promise.resolve(true);
      },
    });
    expect(await host.service.stopped('A@example.org ')).toBe(true);
    await host.service.stopped('a@example.org');
    expect(new Set(asked).size).toBe(1);
    expect(asked[0]).toMatch(/^[0-9a-f]{64}$/u);
    const link = await host.stopLink('letters', 'A@example.org');
    expect(link).not.toContain('example.org');
    expect(await readStopToken(SECRET, link.split('/').at(-1) ?? '')).toEqual({
      kind: 'letters',
      whom: asked[0],
    });
  });

  it('makes the link that stops reminders for its own person', async () => {
    const link = await setting().host.stopLink('reminders', 'a@example.org');
    expect(link).toMatch(/^https:\/\/desk\.test\/api\/stops\//u);
    expect(await readStopToken(SECRET, link.split('/').at(-1) ?? '')).toEqual({
      kind: 'reminders',
      whom: 'object-name',
    });
  });

  it('has a notification kept for an hour, as urgent, in the place of an earlier one about the same', async () => {
    const asked: Headers[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      asked.push(new Headers(init.headers));
      return Promise.resolve(new Response(null, { status: 201 }));
    });
    const [pair, browser] = [await createPushKeys(), await createPushKeys()];
    const { env } = setting();
    Object.assign(env, { PUSH_PUBLIC_KEY: pair.publicKey, PUSH_PRIVATE_KEY: pair.privateKey });
    const { push } = createHost(
      env,
      () => owner,
      () => undefined,
    );
    const device = {
      endpoint: 'https://push.example.com/a',
      keys: { p256dh: browser.publicKey, auth: 'A'.repeat(22) },
      label: 'laptop',
    };
    expect(await push(device, { title: 't', body: 'b', pos: 41 })).toBe('taken');
    expect(['ttl', 'urgency', 'topic'].map((name) => asked[0]?.get(name))).toEqual([
      '3600',
      'high',
      'pos-41',
    ]);
  });

  it('says what became of a mail, and writes no address into the log', async () => {
    const { host, mails, state, env } = setting();
    const mail = {
      to: 'a@example.org',
      subject: 's',
      text: 't',
      html: 'h',
      stopLink: 'https://desk.test/api/stops/token',
    };
    expect(await host.mail('reminder', mail)).toBe('taken');
    expect(mails).toMatchObject([
      {
        to: 'a@example.org',
        from: { email: 'desk@post.test' },
        headers: { 'List-Unsubscribe': '<https://desk.test/api/stops/token>' },
      },
    ]);
    state.refuse = 'E_RATE_LIMIT_EXCEEDED';
    expect(await host.mail('letter', mail)).toBe('later');
    state.refuse = 'E_DELIVERY_FAILED';
    expect(await host.mail('letter', mail)).toBe('unknown');
    expect(state.logs.join()).not.toContain('example.org');
    delete env.POST;
    expect(await host.mail('letter', mail)).toBe('later');
    expect(await host.mail('reminder', mail)).toBe('later');
    expect(await host.mail('letter', { ...mail, to: CHECK_ADDRESS })).toBe('taken');
    expect(mails).toHaveLength(1);
  });
});

describe('when the object acts next', () => {
  it('is told one at a time, and the last word is the one that stays', async () => {
    const told: string[] = [];
    const answers: (() => void)[] = [];
    const { host } = setting({
      expect: (person: string, at: number | null) => {
        told.push(`${person} ${at}`);
        return new Promise<void>((resolve) => answers.push(resolve));
      },
    });
    const all = [host.service.expect(1), host.service.expect(2), host.service.expect(null)];
    expect(told).toEqual(['object-name 1']);
    answers.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(told).toEqual(['object-name 1', 'object-name null']);
    answers.shift()?.();
    await Promise.all(all);
    expect(told).toHaveLength(2);
  });

  function alarmed(fails: boolean) {
    const world = { alarms: [] as (number | null)[], kept: [] as Promise<void>[] };
    const set = createAlarm({
      now: () => 1_000_000,
      set: (at) => void world.alarms.push(at),
      expect: () => (fails ? Promise.reject(new Error('away')) : Promise.resolve()),
      keep: (work) => void world.kept.push(work),
      log: () => undefined,
    });
    return {
      async set(at: number | null) {
        world.alarms.length = 0;
        set(at);
        await Promise.all(world.kept);
        return world.alarms;
      },
    };
  }

  it('is said again a minute later when the directory did not hear it, and never instead of it', async () => {
    const deaf = alarmed(true);
    expect(await deaf.set(9_000_000)).toEqual([9_000_000, 1_060_000]);
    expect(await deaf.set(null)).toEqual([null, 1_060_000]);
    expect(await deaf.set(1_030_000)).toEqual([1_030_000]);
    expect(await alarmed(false).set(9_000_000)).toEqual([9_000_000]);
  });
});

describe('transport for an authorized test renderer', () => {
  it('adds the grant only to the matching new run without storing it in the body', async () => {
    const key = 't'.repeat(43);
    const { env } = setting();
    const send = vi.fn(async (_input: unknown, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', send);
    const host = createHost(
      { ...env, TEST_BROWSER_ACCESS: key, TEST_BROWSER_USERS: owner.endUser },
      () => owner,
      () => undefined,
    );
    const put = (endUserId: string, test = false) =>
      host.platform.putRun('browser-test', {
        capability: 'agent.run@1',
        endUserId,
        request: { input: 'View', web: { browser: true, ...(test ? { browserHost: 'test' } : {}) } },
      });
    await put(owner.endUser);
    await put(owner.endUser, true);
    await host.platform.getRun('browser-test');
    await expect(put('someone-else', true)).rejects.toThrow();
    expect(send.mock.calls.map(([, init]) => {
      expect(String(init?.body)).not.toContain(key);
      return new Headers(init?.headers).get('x-robota-browser-access');
    })).toEqual([null, key, null]);
    expect(send.mock.calls[1]?.[1]?.redirect).toBe('manual');
  });
});
