import { describe, expect, it } from 'vitest';

import { PERSON_HEADER } from '../../../shared/contract';
import { CHECK_ADDRESS } from '../../directory/people';
import { CHECK_TOKEN, setting, SITE } from './setting';

const only = <T>(values: Iterable<T>): T => {
  const [first, ...rest] = values;
  expect(rest).toEqual([]);
  return first as T;
};

describe('signing in', () => {
  it('takes one code, and the object is open before the page has its cookie', async () => {
    const s = setting();
    const jiwoo = s.browser();
    const answer = await jiwoo.signIn('Jiwoo@Example.org', { locale: 'en', zone: 'Europe/Paris' });
    expect(answer).toMatchObject({ status: 200, json: { isNew: true } });
    expect(answer.headers.get('set-cookie')).toMatch(
      /^__Host-assistant_session=.*Max-Age=7776000.*HttpOnly.*Secure/u,
    );
    const [id, object] = only(s.objects);
    expect(object).toMatchObject({
      openings: [{ person: id, email: 'jiwoo@example.org', locale: 'en', zone: 'Europe/Paris' }],
    });
    expect((await jiwoo.ask('GET /api/session')).json).toEqual({ signedIn: true, signUp: true });
    expect((await jiwoo.signIn('jiwoo@example.org')).json).toMatchObject({ isNew: false });
    expect(only(s.objects.values()).openings).toHaveLength(1);
  });

  it('takes a zone nobody knows for none', async () => {
    const s = setting();
    await s.browser().signIn('a@example.org', { locale: 'xx', zone: 'Mars/Base' });
    expect(only(s.objects.values()).openings).toMatchObject([{ locale: 'ko', zone: 'Asia/Seoul' }]);
  });

  it('is made good by the next request when the object could not be opened', async () => {
    const s = setting();
    const jiwoo = s.browser();
    s.world.failOpen = 2;
    expect((await jiwoo.signIn('a@example.org', { locale: 'en', zone: 'UTC' })).status).toBe(200);
    const change = () => jiwoo.ask('PATCH /api/me/profile', { body: { speech: 'casual' } });
    expect((await change()).status).toBe(503);
    expect((await change()).json).toMatchObject({
      profile: { speech: 'casual', locale: 'en', zone: 'UTC' },
    });
    expect((await change()).status).toBe(200);
    expect(only(s.objects.values()).openings).toHaveLength(3);
  });

  it('ends the session the browser had, whoever it belonged to, and no other', async () => {
    const s = setting();
    const shared = s.browser();
    const phone = s.browser();
    await phone.signIn('first@example.org');
    await shared.signIn('first@example.org');
    const before = shared.cookie;
    await shared.signIn('second@example.org');
    const after = shared.cookie;
    const signedIn = async (cookie: string) => {
      const browser = s.browser();
      browser.cookie = cookie;
      return (await browser.ask('GET /api/session')).json['signedIn'];
    };
    expect([await signedIn(before), await signedIn(after), await signedIn(phone.cookie)]).toEqual([
      false,
      true,
      true,
    ]);
    // A cookie that belongs to nobody ends nothing and says nothing.
    shared.cookie = `__Host-assistant_session=${'x'.repeat(43)}`;
    expect((await shared.signIn('third@example.org')).status).toBe(200);
    expect(await signedIn(after)).toBe(true);
  });

  it('answers every address alike when nobody new may sign in', async () => {
    const s = setting({ signUp: false });
    const answer = await s.browser().ask('POST /api/session/code', {
      body: { email: 'new@example.org', locale: 'ko' },
    });
    expect(answer).toMatchObject({ status: 202, json: { requestId: expect.any(String) } });
    expect(s.world.mails).toEqual([]);
  });

  it('sends the code in the language of the page', async () => {
    const s = setting();
    const ask = (email: string, locale: string) =>
      s.browser().ask('POST /api/session/code', { body: { email, locale } });
    await ask('a@example.org', 'en');
    await ask('b@example.org', 'ko');
    const [english, korean] = s.world.mails;
    expect(english?.subject).toMatch(/^\d{6} is your Desk sign-in code$/u);
    expect(korean?.subject).toMatch(/^Desk \p{Script=Hangul}+ \p{Script=Hangul}+: \d{6}$/u);
    expect(korean?.html).toContain(/\d{6}/u.exec(korean?.subject ?? '')?.[0] ?? 'none');
  });
});

describe('a request of a person', () => {
  it('reaches nobody without a live session', async () => {
    const s = setting();
    const stranger = s.browser();
    for (const cookie of ['', `__Host-assistant_session=${'x'.repeat(43)}`, 'other=1']) {
      stranger.cookie = cookie;
      for (const route of ['GET /api/me/export', 'DELETE /api/me/memories', 'GET /api/me/none'])
        expect((await stranger.ask(route)).json).toMatchObject({ error: { code: 'signed_out' } });
    }
    expect((await stranger.ask('DELETE /api/account')).status).toBe(401);
    expect(s.objects.size).toBe(0);
  });

  it('may have no body, which the runtime hands on as an empty one', async () => {
    const s = setting();
    const a = s.browser();
    await a.signIn('a@example.org');
    const request = new Request(`${SITE}/api/me/memories/none?words=1`, {
      method: 'DELETE',
      headers: { cookie: a.cookie, origin: SITE, [PERSON_HEADER]: (await a.person()) ?? '' },
      body: new Uint8Array(),
    });
    expect(request.body).not.toBeNull();
    expect((await s.api(request)).status).toBe(404);
  });

  it('reaches the object of its session, whatever else it says', async () => {
    const s = setting();
    const [a, b] = [s.browser(), s.browser()];
    await a.signIn('a@example.org');
    await b.signIn('b@example.org');
    const [first, second] = [...s.objects.keys()];
    await b.ask(`PATCH /api/me/profile?person=${first}&userId=${first}`, {
      body: { person: first, session: 'x', callMe: 'B' },
      headers: { 'x-person': first ?? '' },
    });
    expect(s.objects.get(first ?? '')?.asked).toEqual([]);
    const [asked] = s.objects.get(second ?? '')?.asked ?? [];
    expect(asked).toMatchObject({
      method: 'PATCH',
      path: '/profile',
      query: { person: first, userId: first },
      body: { callMe: 'B' },
    });
    expect(asked?.session).toMatch(/^[0-9a-f]{64}$/u);
    expect(b.cookie).not.toContain(asked?.session);
  });

  it('may leave out the body where there is nothing to say, and is bounded where there is', async () => {
    const s = setting();
    const a = s.browser();
    await a.signIn('a@example.org');
    await a.ask('POST /api/me/turns/t1/again');
    expect(only(s.objects.values()).asked.at(-1)).toMatchObject({
      path: '/turns/t1/again',
      body: {},
    });
    const big = { text: 'x'.repeat(64 * 1024) };
    for (const input of [{ body: big }, { raw: '[1]' }, { raw: 'no json' }])
      expect((await a.ask('POST /api/me/messages', input)).status).toBe(400);
    expect(only(s.objects.values()).asked).toHaveLength(1);
  });

  it.each(['start', 'snapshot', 'assist', 'click', 'auto', 'step', 'pause'])(
    'withholds private browser replies when sign-out races %s',
    async (action) => {
      const s = setting();
      const a = s.browser();
      await a.signIn('a@example.org');
      const object = only(s.objects.values());
      object.request = async ({ body }) => {
        if (body['action'] === 'stop') return { status: 200, body: { status: 'closed' } };
        await a.ask('DELETE /api/session');
        return {
          status: 200,
          body: { status: 'open', viewer: 'private viewer', remainingMs: 91000 },
        };
      };
      const response = await a.ask('POST /api/me/remote-browser', {
        body: { action, control: 'tab', url: 'https://www.example.org/' },
      });
      expect(response.status).toBe(401);
      expect(JSON.stringify(response.json)).not.toContain('private viewer');
    },
  );

  it('withholds browser views if the session ended while a request was open', async () => {
    const s = setting();
    const a = s.browser();
    await a.signIn('a@example.org');
    const object = only(s.objects.values());
    object.request = async () => {
      await a.ask('DELETE /api/session');
      return { status: 200, body: { browser: ['private view'] } };
    };
    const answer = await a.ask('GET /api/me/changes?after=0&wait=0');
    expect(answer.status).toBe(401);
    expect(JSON.stringify(answer.json)).not.toContain('private view');
  });

  it('answers a page that was opened for somebody else as signed out, and changes nothing', async () => {
    const s = setting();
    const shared = s.browser();
    await shared.signIn('a@example.org');
    const before = (await shared.ask('GET /api/me/start')).json['person'] as string;
    await shared.signIn('b@example.org');
    const cookie = shared.cookie;
    const [, second] = [...s.objects.values()];
    const asked = second?.asked.length;
    for (const named of [before, '', 'nobody'])
      for (const route of [
        'GET /api/me/changes?after=0&wait=0',
        'GET /api/me/export',
        'POST /api/me/messages',
        'POST /api/me/thread/search',
        'POST /api/me/temporary-search',
      ]) {
        const answer = await shared.ask(route, {
          headers: { [PERSON_HEADER]: named },
          ...(route.startsWith('POST') ? { body: { id: 'words-of-a', text: 'mine', at: '' } } : {}),
        });
        expect(answer).toMatchObject({ status: 401, json: { error: { code: 'signed_out' } } });
        expect(answer.headers.has('set-cookie')).toBe(false);
      }
    expect(second?.asked).toHaveLength(asked ?? -1);
    // Nor does signing out there, or leaving, end anything of the other person.
    for (const [route, body] of [
      ['DELETE /api/session', {}],
      ['DELETE /api/account', { confirm: 'b@example.org' }],
    ] as const) {
      const answer = await shared.ask(route, { headers: { [PERSON_HEADER]: before }, body });
      expect(answer).toMatchObject({ status: 401, json: { error: { code: 'signed_out' } } });
      expect(answer.headers.has('set-cookie')).toBe(false);
    }
    // The person who is there goes on undisturbed.
    expect(shared.cookie).toBe(cookie);
    expect((await shared.ask('GET /api/me/agenda')).status).toBe(200);
  });

  it('that writes is taken only from the pages of the service', async () => {
    const s = setting();
    const a = s.browser();
    await a.signIn('a@example.org');
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
      const answer = await a.ask('PATCH /api/me/profile', { body: {}, headers });
      expect(answer.json).toMatchObject({ error: { code: 'forbidden' } });
    }
    expect(only(s.objects.values()).asked).toEqual([]);
  });

  it('is counted by network, and messages also by person', async () => {
    const s = setting();
    const a = s.browser('2001:db8:1:2ff:3::1');
    await a.signIn('a@example.org');
    s.world.limited.length = 0;
    await a.ask('POST /api/me/messages', { body: {} });
    const id = only(s.objects.keys());
    expect(s.world.limited).toEqual(['api 2001:db8:1:200::/56', `say ${id}`]);
    s.world.busy.add('say');
    expect((await a.ask('POST /api/me/messages', { body: {} })).status).toBe(429);
    expect((await a.ask('GET /api/me/agenda')).status).not.toBe(429);
    s.world.busy.add('api');
    expect((await a.ask('GET /api/me/agenda')).json).toMatchObject({
      error: { code: 'rate_limited' },
    });
  });

  it('keeps the cookie of somebody who comes back, or who was shown a notification', async () => {
    const s = setting();
    const a = s.browser();
    await a.signIn('a@example.org');
    const set = async (route: string, body?: unknown) =>
      (await a.ask(route, body ? { body } : {})).headers.has('set-cookie');
    expect(await set('GET /api/me/start')).toBe(true);
    expect(await set('POST /api/me/shown', { pos: 1 })).toBe(true);
    expect(await set('GET /api/me/changes?after=0')).toBe(false);
  });

  it('gets the download as a file one can read', async () => {
    const s = setting();
    const a = s.browser();
    await a.signIn('a@example.org');
    const file = await a.ask('GET /api/me/export');
    expect(file.headers.get('content-disposition')).toBe(
      'attachment; filename="assistant-2026-12-19.json"',
    );
    expect(file.text).toContain('\n  "profile": {\n');
  });
});

it('signing out ends the session in this browser only', async () => {
  const s = setting();
  const [a, phone] = [s.browser(), s.browser()];
  await a.signIn('a@example.org');
  await phone.signIn('a@example.org');
  const { cookie } = a;
  expect((await a.ask('DELETE /api/session', { body: {} })).status).toBe(200);
  expect(a.cookie).toBe('');
  a.cookie = cookie;
  expect((await a.ask('GET /api/me/start')).status).toBe(401);
  expect((await phone.ask('GET /api/me/start')).status).toBe(200);
});

describe('leaving', () => {
  it('takes the address typed as it is, and ends every session at once', async () => {
    const s = setting();
    const [a, phone] = [s.browser(), s.browser()];
    await a.signIn('a@example.org');
    await phone.signIn('a@example.org');
    for (const body of [{}, { confirm: 'b@example.org' }, { confirm: true }])
      expect((await a.ask('DELETE /api/account', { body })).status).toBe(400);
    expect(
      (await a.ask('DELETE /api/account', { body: { confirm: ' A@example.org' } })).status,
    ).toBe(200);
    expect(a.cookie).toBe('');
    expect((await phone.ask('GET /api/me/start')).status).toBe(401);
  });
});

describe('an opening that is overtaken by leaving', () => {
  /** The first request finds the object not open yet; its opening arrives when `goOn` is called. */
  async function overtaken() {
    const s = setting();
    const [slow, other] = [s.browser(), s.browser()];
    await other.signIn('a@example.org');
    s.world.failOpen = 1;
    s.world.now += 61_000;
    // As after a sign-in that broke off while the object was opened.
    s.directory.leave(only(s.objects.keys()));
    await s.work();
    await slow.signIn('a@example.org');
    let goOn = () => {};
    let arrived = () => {};
    const onItsWay = new Promise<void>((resolve) => (arrived = resolve));
    const held = new Promise<void>((resolve) => (goOn = resolve));
    s.world.beforeOpen = () => (arrived(), held);
    const answer = slow.ask('PATCH /api/me/profile', { body: { callMe: 'A' } });
    await onItsWay;
    const id = [...s.objects.keys()].at(-1) ?? '';
    return { s, slow, answer, goOn, object: s.objects.get(id)!, id };
  }

  it('leaves nothing behind, and the request is answered as signed out', async () => {
    const { s, slow, answer, goOn, object } = await overtaken();
    const confirm = { body: { confirm: 'a@example.org' } };
    const phone = s.browser();
    phone.cookie = slow.cookie;
    expect((await phone.ask('DELETE /api/account', confirm)).status).toBe(200);
    await s.work();
    goOn();
    expect((await answer).json).toMatchObject({ error: { code: 'signed_out' } });
    expect(object.holdsData()).toBe(true);
    await s.work();
    expect(object.holdsData()).toBe(false);
    expect(object.asked).toEqual([]);
    // The one who had left before is gone from the platform as well.
    expect(s.world.forgotten).toHaveLength(1);
    expect(s.world.logs).not.toContain('failed');
  });
});

it('somebody who leaves while signing in elsewhere is not given a session that has ended', async () => {
  const s = setting();
  const [first, second] = [s.browser(), s.browser()];
  s.world.failOpen = 1;
  await first.signIn('a@example.org');
  s.world.beforeOpen = () => {
    s.world.beforeOpen = undefined;
    s.directory.leave(only(s.objects.keys()));
    return Promise.resolve();
  };
  expect((await second.signIn('a@example.org')).status).toBe(503);
  expect(second.cookie).toBe('');
});

describe('the live check', () => {
  const route = 'POST /api/check/session';
  const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

  it('opens a session of its own account and ends the one before', async () => {
    const s = setting({ signUp: false });
    const [one, two] = [s.browser(), s.browser()];
    const answer = await one.ask(route, {
      headers: { ...bearer(CHECK_TOKEN).headers, 'sec-fetch-site': 'cross-site' },
    });
    expect(answer).toMatchObject({ status: 200, json: { ok: true } });
    expect((await one.ask('PATCH /api/me/profile', { body: {} })).json).toMatchObject({
      profile: { email: CHECK_ADDRESS },
    });
    await two.ask(route, bearer(CHECK_TOKEN));
    expect(s.objects.size).toBe(1);
    expect((await one.ask('GET /api/session')).json['signedIn']).toBe(false);
    expect((await two.ask('GET /api/session')).json['signedIn']).toBe(true);
  });

  it('is nobody who can sign in with a code, and is answered like everybody', async () => {
    const s = setting();
    await s.browser().ask(route, bearer(CHECK_TOKEN));
    const ask = (email: string) =>
      s.browser().ask('POST /api/session/code', { body: { email, locale: 'ko' } });
    const [check, other] = [await ask(CHECK_ADDRESS.toUpperCase()), await ask('a@example.org')];
    expect([check.status, Object.keys(check.json)]).toEqual([
      other.status,
      Object.keys(other.json),
    ]);
    expect(s.world.mails.map(({ to }) => to)).toEqual(['a@example.org']);
    expect(s.codesKept()).toBe(1);
  });

  it('is not there without the secret or with a wrong one', async () => {
    const missing = await setting().browser().ask('POST /api/none');
    for (const [s, input] of [
      [setting({ check: false }), bearer(CHECK_TOKEN)],
      [setting(), bearer('wrong')],
      [setting(), {}],
    ] as const) {
      const answer = await s.browser().ask(route, input);
      expect([answer.status, answer.text]).toEqual([404, missing.text]);
      expect(s.objects.size).toBe(0);
    }
  });
});

it('the health says the schema and how many are late, and nothing about anybody', async () => {
  const s = setting();
  const a = s.browser();
  await a.signIn('a@example.org');
  s.directory.expect(only(s.objects.keys()), s.world.now - 11 * 60_000);
  const response = await s.api(new Request(`${SITE}/api/health`));
  expect(await response.json()).toEqual({ ok: true, schema: expect.any(Number), late: 1 });
});
