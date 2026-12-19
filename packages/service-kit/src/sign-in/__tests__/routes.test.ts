import { describe, expect, it } from 'vitest';

import { createHttpFrame, type TFrameCode } from '../../http/frame.js';
import { buildMail, type IMail } from '../../mail.js';
import { numberOf, textOf } from '../../sql.js';
import { nodeSql } from '../../testing/node/index.js';
import { sessionCookies, type ISessionLife } from '../cookies.js';
import { hashToken } from '../digests.js';
import { createSignIn, type ISignInDeps, type TSignInCode } from '../routes.js';
import { CODE_RESEND_MS } from '../code.js';
import { SIGN_IN_SCHEMA, createSignInRules } from '../rules.js';
import type { ISignInStore } from '../store-port.js';

const START = Date.UTC(2026, 11, 19, 12);
const DAY = 86_400_000;
const SECRET = 'a-test-secret-of-at-least-32-characters!!';
const NAME = '__Host-companion_session';
const STATUS: Record<TSignInCode | TFrameCode | 'not_invited', number> = {
  invalid: 400,
  signed_out: 401,
  code_wrong: 401,
  code_expired: 401,
  forbidden: 403,
  not_invited: 403,
  not_found: 404,
  codes_daily_limit: 429,
  rate_limited: 429,
  unavailable: 503,
};

type TLocale = 'en' | 'ko';
type TBody = Record<string, unknown>;

/**
 * A service that shares nothing with another but the kit: its own cookie, people in a table of their own
 * shape, longer sessions that are renewed, and an error code of its own.
 */
function companion(
  deps: Partial<ISignInDeps<TLocale>> = {},
  session: ISessionLife = { lifetimeMs: 90 * DAY, renewed: true },
) {
  const { sql } = nodeSql();
  sql.run(
    'CREATE TABLE people (mailbox TEXT PRIMARY KEY, handle TEXT NOT NULL, ready INTEGER NOT NULL)',
  );
  for (const statement of SIGN_IN_SCHEMA) sql.run(statement);
  const personBy = (column: 'mailbox' | 'handle', value: string) =>
    sql.all(`SELECT * FROM people WHERE ${column} = ?`, value)[0];
  const rules = createSignInRules(
    sql,
    {
      find: (email) => {
        const person = personBy('mailbox', email);
        return person && textOf(person, 'handle');
      },
      admit: ({ email, newId }) => {
        sql.run('INSERT OR IGNORE INTO people VALUES (?, ?, 0)', email, newId);
        const person = personBy('mailbox', email) ?? {};
        return { userId: textOf(person, 'handle'), isNew: numberOf(person, 'ready') === 0 };
      },
    },
    session,
  );
  const ended: string[] = [];
  const store: ISignInStore = {
    issueCode: async (...args) => rules.issueCode(...args),
    confirmCode: async (request) => rules.confirmCode(request),
    withdrawCode: async (...args) => rules.withdrawCode(...args),
    redeemCode: async (...args) => rules.redeemCode(...args),
    getSession: async (hash, now) => {
      const userId = rules.sessionAccount(hash, now);
      const person = userId && personBy('handle', userId);
      return userId && person ? { userId, email: textOf(person, 'mailbox') } : undefined;
    },
    endSession: async (hash) => {
      ended.push(hash);
      rules.endSession(hash);
    },
  };
  const clock = { now: START };
  const mails: IMail[] = [];
  const logs: string[] = [];
  const frame = createHttpFrame<TSignInCode | 'not_invited'>({
    status: STATUS,
    maxBodyBytes: 10_000,
    log: (event) => logs.push(event),
  });
  const signIn = createSignIn<TLocale>(frame, {
    store,
    secret: SECRET,
    cookies: sessionCookies('companion_session', session),
    locales: ['en', 'ko'],
    composeCode: ({ to, code, locale }) =>
      buildMail(to, 'companion@mail.example', `${locale} ${code}`, { paragraphs: [code] }),
    send: async (mail) => void mails.push(mail),
    limiters: {},
    signUp: true,
    showCodes: false,
    show: () => undefined,
    now: () => clock.now,
    log: (event) => logs.push(event),
    ...deps,
  });
  const api = frame.serve([
    ...signIn.routes,
    [
      'GET',
      /^\/api\/plans$/u,
      async ({ request, url }) => {
        await signIn.requireUser(request, url);
        return frame.refuse('not_invited');
      },
    ],
  ]);

  async function call(method: string, path: string, body?: TBody, cookie?: string, net = '1') {
    const response = await api(
      new Request(`https://companion.example${path}`, {
        method,
        headers: {
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
          'cf-connecting-ip': `203.0.113.${net}`,
          ...(cookie ? { cookie } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return {
      status: response.status,
      body: (await response.json()) as TBody,
      cookie: response.headers.get('set-cookie'),
    };
  }
  const ask = (email: string, net?: string) =>
    call('POST', '/api/session/code', { email, locale: 'ko' }, undefined, net);
  /** Asks for a code and answers it from the mail; the browser may still hold an earlier cookie. */
  async function enter(email: string, options: { fields?: TBody; cookie?: string } = {}) {
    const { requestId } = (await ask(email)).body;
    const code = /\d{6}/u.exec(mails.at(-1)?.subject ?? '')?.[0];
    return call(
      'POST',
      '/api/session',
      { email, requestId, code, ...options.fields },
      options.cookie,
    );
  }
  const holding = (answer: { cookie: string | null }) => answer.cookie?.split(';')[0] ?? '';
  const signedInAs = async (cookie: string) =>
    (await call('GET', '/api/session', undefined, cookie)).body.user;
  const digestOf = (cookie: string) => hashToken(SECRET, cookie.slice(NAME.length + 1));
  return { sql, rules, clock, mails, logs, ended, call, ask, enter, holding, signedInAs, digestOf };
}

describe('a service with accounts, a cookie and codes of its own', () => {
  it('signs a person in by the code it mailed, and out again', async () => {
    const c = companion();
    const answer = await c.enter('Jo@X.com ');
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ user: { email: 'jo@x.com' }, signUp: true });
    expect(answer.cookie).toMatch(/^__Host-companion_session=[\w-]{43}; Max-Age=7776000; /u);
    expect(c.mails[0]).toMatchObject({ to: 'jo@x.com', from: 'companion@mail.example' });
    const cookie = c.holding(answer);
    expect((await c.call('GET', '/api/plans', undefined, cookie)).body.error).toMatchObject({
      code: 'not_invited',
    });
    const left = await c.call('DELETE', '/api/session', undefined, cookie);
    expect(left.cookie).toMatch(/^__Host-companion_session=; Max-Age=0; /u);
    expect(await c.signedInAs(cookie)).toBeNull();
    expect((await c.call('GET', '/api/plans', undefined, cookie)).status).toBe(401);
  });

  it('answers alike whether or not it knows an address or lets anybody new in', async () => {
    const c = companion({ signUp: false });
    c.sql.run("INSERT INTO people VALUES ('jo@x.com', 'p1', 1)");
    const [known, unknown] = [await c.ask('jo@x.com', '1'), await c.ask('new@x.com', '2')];
    const again = await c.ask('jo@x.com', '1');
    for (const answer of [known, unknown, again]) {
      expect(answer.status).toBe(202);
      expect(answer.body).toEqual({ requestId: expect.stringMatching(/^[\w-]{22}$/u) });
    }
    expect(c.mails.map((mail) => mail.to)).toEqual(['jo@x.com']);
  });

  it('gives the count back for a mail it could not send, and not for one its recipient refused', async () => {
    let failure = 'E_INTERNAL';
    const c = companion({
      send: () => Promise.reject(Object.assign(new Error('no'), { code: failure })),
    });
    const counted = () => c.sql.all("SELECT count FROM code_days WHERE net = '*'")[0]?.count;
    expect((await c.ask('jo@x.com')).status).toBe(503);
    expect(counted()).toBe(0);
    failure = 'E_RECIPIENT_REFUSED';
    expect((await c.ask('jo@x.com')).status).toBe(202);
    expect(counted()).toBe(1);
    expect(c.sql.all('SELECT * FROM codes')).toEqual([]);
  });

  it('mails a code, and shows it nowhere but on this machine', async () => {
    const shown: string[] = [];
    const c = companion({ showCodes: true, show: (code) => shown.push(code) });
    await c.ask('jo@x.com');
    expect([shown.length, c.mails.length]).toEqual([0, 1]);
  });
});

describe('the step between a right code and the cookie', () => {
  it('is told who signed in and what the page sent, and adds to the answer', async () => {
    const seen: unknown[] = [];
    const c = companion({
      opened: async (session) => {
        seen.push(session);
        return { firstDay: true, user: 'somebody else' };
      },
    });
    const answer = await c.enter('jo@x.com', { fields: { zone: 'Asia/Seoul' } });
    expect(answer.body).toEqual({ user: { email: 'jo@x.com' }, signUp: true, firstDay: true });
    expect(seen).toEqual([
      {
        userId: expect.any(String),
        email: 'jo@x.com',
        isNew: true,
        body: expect.objectContaining({ zone: 'Asia/Seoul' }),
        now: START,
      },
    ]);
  });

  it('signs nobody in when it fails, and the next code finds the person still new', async () => {
    const seen: boolean[] = [];
    let down = true;
    const c = companion({
      opened: async ({ isNew, userId }) => {
        seen.push(isNew);
        if (down) throw new Error('the place for the person could not be made');
        c.sql.run('UPDATE people SET ready = 1 WHERE handle = ?', userId);
      },
    });
    const failed = await c.enter('jo@x.com');
    expect(failed).toMatchObject({ status: 503, cookie: null });
    expect(failed.body.error).toMatchObject({ code: 'unavailable' });
    expect(c.sql.all('SELECT * FROM sessions')).toEqual([]);
    down = false;
    c.clock.now += CODE_RESEND_MS;
    const next = await c.enter('jo@x.com');
    expect(next.status).toBe(200);
    expect(await c.signedInAs(c.holding(next))).toEqual({ email: 'jo@x.com' });
    c.clock.now += CODE_RESEND_MS;
    await c.enter('jo@x.com');
    expect(seen).toEqual([true, true, false]);
  });
});

describe('signing in over an open session', () => {
  it('ends that one and says which it was, where the service wants it', async () => {
    const told: (string | undefined)[] = [];
    const c = companion({
      endsPrevious: true,
      opened: async ({ previous }) => void told.push(previous),
    });
    const first = c.holding(await c.enter('jo@x.com'));
    const second = c.holding(await c.enter('kim@x.com', { cookie: first }));
    expect(told).toEqual([undefined, await c.digestOf(first)]);
    expect(c.ended).toEqual([await c.digestOf(first)]);
    expect(await c.signedInAs(first)).toBeNull();
    expect(await c.signedInAs(second)).toEqual({ email: 'kim@x.com' });
  });

  it('keeps it when the new one does not come about', async () => {
    let down = false;
    const c = companion({
      endsPrevious: true,
      opened: async () => {
        if (down) throw new Error('down');
      },
    });
    const first = c.holding(await c.enter('jo@x.com'));
    down = true;
    expect((await c.enter('kim@x.com', { cookie: first })).status).toBe(503);
    expect(await c.signedInAs(first)).toEqual({ email: 'jo@x.com' });
  });

  it('leaves it open where the service does not ask', async () => {
    const c = companion();
    const first = c.holding(await c.enter('jo@x.com'));
    await c.enter('kim@x.com', { cookie: first });
    expect(await c.signedInAs(first)).toEqual({ email: 'jo@x.com' });
    expect(c.ended).toEqual([]);
  });
});

describe('the cookie of a session that is used', () => {
  it('is set again with the session, so both last as long', async () => {
    const c = companion();
    const cookie = c.holding(await c.enter('jo@x.com'));
    c.clock.now += 80 * DAY;
    const answer = await c.call('GET', '/api/session', undefined, cookie);
    expect(c.holding(answer)).toBe(cookie);
    expect(answer.cookie).toContain('Max-Age=7776000');
    c.clock.now += 80 * DAY;
    expect(await c.signedInAs(cookie)).toEqual({ email: 'jo@x.com' });
    c.clock.now += 90 * DAY;
    const late = await c.call('GET', '/api/session', undefined, cookie);
    expect(late).toMatchObject({ body: { user: null }, cookie: null });
  });

  it('is left alone where sessions are not renewed', async () => {
    const c = companion({}, { lifetimeMs: 30 * DAY, renewed: false });
    const cookie = c.holding(await c.enter('jo@x.com'));
    expect((await c.call('GET', '/api/session', undefined, cookie)).cookie).toBeNull();
    c.clock.now += 30 * DAY;
    expect(await c.signedInAs(cookie)).toBeNull();
  });
});
