import { describe, expect, it } from 'vitest';

import { ACCENTS, LIMITS } from '../../shared/contract';
import { createApi } from '../api';
import { catalog } from '../messages';
import { SCHEMA_VERSION, TABLES } from '../store';
import { harness, makeAgent, publishAgent, SECRET, START, type IHarness } from './helpers';

const DAY = 86_400_000;
const count = (h: IHarness, table: string) =>
  (h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const codeOf = (h: IHarness) =>
  /\b(\d{6})\b/u.exec(h.mails[h.mails.length - 1]?.subject ?? '')?.[1] ?? '';

describe('sign-in', () => {
  it('answers 202 for every well-formed address and mails the code only when allowed', async () => {
    const h = harness();
    const post = (email: string) =>
      h.call('POST', '/api/session/code', { body: { email, locale: 'en' } });
    expect((await post('a@x.com')).status).toBe(202);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]?.to).toBe('a@x.com');
    expect((await post('A@X.com')).status).toBe(202);
    expect(h.mails).toHaveLength(1);
    for (let i = 1; i <= 6; i += 1) {
      h.clock.now = START + i * 61_000;
      expect((await post('a@x.com')).status).toBe(202);
    }
    expect(h.mails).toHaveLength(5);
    expect((await post('not-an-address')).status).toBe(400);
    expect((await post('b@x.com')).status).toBe(202);
  });

  it('is limited by the visitor address', async () => {
    const h = harness();
    h.limited.add('signIn');
    const r = await h.call('POST', '/api/session/code', {
      body: { email: 'a@x.com', locale: 'en' },
    });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('rate_limited');
    expect(h.mails).toHaveLength(0);
    const opened = await h.call('POST', '/api/session', {
      body: { email: 'a@x.com', code: '123456' },
    });
    expect(opened.body.error.code).toBe('rate_limited');
  });

  it('opens a session with the right code, once', async () => {
    const h = harness();
    await h.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
    const code = codeOf(h);
    const wrong = await h.call('POST', '/api/session', {
      body: { email: 'a@x.com', code: code === '000000' ? '111111' : '000000' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('code_wrong');
    const opened = await h.call('POST', '/api/session', { body: { email: 'a@x.com', code } });
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({ user: { email: 'a@x.com' }, signUp: true });
    const cookie = opened.headers.get('set-cookie') ?? '';
    for (const part of [
      '__Host-desk_session=',
      'Secure',
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=2592000',
    ])
      expect(cookie).toContain(part);
    const again = await h.call('POST', '/api/session', { body: { email: 'a@x.com', code } });
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('code_expired');
  });

  it('kills a code after five wrong tries and when it is old or never issued', async () => {
    const h = harness();
    await h.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
    const code = codeOf(h);
    const bad = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1)
      expect(
        (await h.call('POST', '/api/session', { body: { email: 'a@x.com', code: bad } })).body.error
          .code,
      ).toBe('code_wrong');
    expect(
      (await h.call('POST', '/api/session', { body: { email: 'a@x.com', code } })).body.error.code,
    ).toBe('code_expired');
    expect(
      (await h.call('POST', '/api/session', { body: { email: 'none@x.com', code: '123456' } })).body
        .error.code,
    ).toBe('code_expired');
    await h.call('POST', '/api/session/code', { body: { email: 'b@x.com', locale: 'en' } });
    h.clock.now += 11 * 60_000;
    expect(
      (await h.call('POST', '/api/session', { body: { email: 'b@x.com', code: codeOf(h) } })).body
        .error.code,
    ).toBe('code_expired');
  });

  it('stores only digests of codes and tokens', async () => {
    const h = harness();
    await h.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
    const code = codeOf(h);
    const row = h.db.prepare('SELECT hash FROM codes').get() as { hash: string };
    expect(row.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(row.hash).not.toContain(code);
    const cookie = await h.signIn('a@x.com').catch(() => '');
    expect(cookie).toBe('');
    h.clock.now += 61_000;
    const real = await h.signIn('a@x.com');
    const token = real.split('=')[1] ?? '';
    const sessions = JSON.stringify(h.db.prepare('SELECT * FROM sessions').all());
    expect(sessions).not.toContain(token);
  });

  it('shows the session and signs out on the server', async () => {
    const h = harness();
    expect((await h.call('GET', '/api/session')).body).toEqual({ user: null, signUp: true });
    const cookie = await h.signIn('a@x.com');
    expect((await h.call('GET', '/api/session', { cookie })).body).toEqual({
      user: { email: 'a@x.com' },
      signUp: true,
    });
    const out = await h.call('DELETE', '/api/session', { cookie });
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(count(h, 'sessions')).toBe(0);
    expect((await h.call('GET', '/api/session', { cookie })).body).toEqual({
      user: null,
      signUp: true,
    });
    expect((await h.call('GET', '/api/agents', { cookie })).body.error.code).toBe('signed_out');
  });

  it('uses a plain cookie only on http loopback', async () => {
    const h = harness();
    const request = (path: string, body: unknown) =>
      new Request(`http://localhost:8797${path}`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const asked = await h.api(request('/api/session/code', { email: 'a@x.com', locale: 'en' }));
    const { requestId } = (await asked.json()) as { requestId: string };
    const opened = await h.api(
      request('/api/session', { email: 'a@x.com', code: codeOf(h), requestId }),
    );
    const cookie = opened.headers.get('set-cookie') ?? '';
    expect(cookie.startsWith('desk_session=')).toBe(true);
    expect(cookie).not.toContain('Secure');
  });

  it.each([
    { noMailer: true, mailed: 0, skipped: 2 },
    { noMailer: false, mailed: 1, skipped: 1 },
  ])(
    'prints the code instead of mailing it only on loopback with the switch on: %j',
    async (run) => {
      const h = harness({ ...(run.noMailer ? { noMailer: true } : {}), showCodes: true });
      const send = (host: string) =>
        h.api(
          new Request(
            `${host.startsWith('localhost') ? 'http' : 'https'}://${host}/api/session/code`,
            {
              method: 'POST',
              headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
              body: JSON.stringify({ email: 'a@x.com', locale: 'en' }),
            },
          ),
        );
      expect((await send('desk.example')).status).toBe(202);
      expect(h.shown).toEqual([]);
      h.clock.now += 61_000;
      expect((await send('localhost:8797')).status).toBe(202);
      expect(h.shown).toHaveLength(1);
      expect(h.shown[0]).toMatch(/^\d{6}$/u);
      expect(h.logs.filter((entry) => entry.event === 'mail skipped')).toHaveLength(run.skipped);
      expect(h.mails).toHaveLength(run.mailed);
      expect(JSON.stringify(h.logs)).not.toContain(h.shown[0]);
      const quiet = harness({ noMailer: true });
      await quiet.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
      expect(quiet.shown).toEqual([]);
    },
  );

  it('writes mail in the language asked for and never logs an address or code', async () => {
    const h = harness();
    await h.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'ko' } });
    expect(h.mails[0]?.subject).toBe(catalog('ko').mail.code.subject.replace('{code}', codeOf(h)));
    const failing = harness({
      send: async () => {
        throw Object.assign(new Error('a@x.com refused'), { code: 'E_REJECT' });
      },
    });
    await failing.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
    expect(failing.logs).toContainEqual({ event: 'mail failed', detail: { kind: 'E_REJECT' } });
    expect(JSON.stringify(failing.logs)).not.toContain('a@x.com');
  });
});

describe('requests', () => {
  it('refuses a write that is not from the same origin', async () => {
    const h = harness();
    const body = { email: 'a@x.com', locale: 'en' };
    expect((await h.call('POST', '/api/session/code', { body, origin: false })).status).toBe(403);
    expect(
      (
        await h.call('POST', '/api/session/code', {
          body,
          origin: false,
          headers: { 'sec-fetch-site': 'cross-site' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.call('POST', '/api/session/code', {
          body,
          origin: false,
          headers: { origin: 'https://evil.test' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.call('POST', '/api/session/code', {
          body,
          origin: false,
          headers: { origin: 'https://desk.test' },
        })
      ).status,
    ).toBe(202);
    expect(
      (
        await h.call('DELETE', '/api/session', {
          origin: false,
          headers: { 'sec-fetch-site': 'same-site' },
        })
      ).status,
    ).toBe(403);
    expect((await h.call('GET', '/api/session', { origin: false })).status).toBe(200);
  });

  it('requires a JSON content type and a JSON object for bodies', async () => {
    const h = harness();
    const base = { email: 'a@x.com', locale: 'en' };
    const wrong = await h.call('POST', '/api/session/code', {
      raw: JSON.stringify(base),
      headers: { 'content-type': 'text/plain' },
    });
    expect(wrong.status).toBe(400);
    expect((await h.call('POST', '/api/session/code', { raw: '[1]' })).status).toBe(400);
    expect((await h.call('POST', '/api/session/code', { raw: '{nope' })).status).toBe(400);
    expect(
      (
        await h.call('POST', '/api/session/code', {
          raw: JSON.stringify({ ...base, pad: 'x'.repeat(500_000) }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await h.call('POST', '/api/session/code', {
          raw: JSON.stringify(base),
          headers: { 'content-type': 'application/json; charset=utf-8' },
        })
      ).status,
    ).toBe(202);
  });

  it('answers 404 for an unknown path and 503 for a store that fails, without leaking the cause', async () => {
    const h = harness();
    expect((await h.call('GET', '/api/nothing')).status).toBe(404);
    const broken = harness();
    broken.deps.store.ping = async () => {
      throw new Error('secret detail');
    };
    const failed = await createWith(broken).call('GET', '/api/health');
    expect(failed.status).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain('secret detail');
  });

  function createWith(h: IHarness) {
    return {
      call: async (method: string, path: string) => {
        const response = await createApi(h.deps)(
          new Request(`https://desk.test${path}`, { method }),
        );
        return { status: response.status, body: await response.json() };
      },
    };
  }

  it('reports health after touching the store', async () => {
    expect((await harness().call('GET', '/api/health')).body).toEqual({
      ok: true,
      schema: SCHEMA_VERSION,
    });
  });
});

describe('agents', () => {
  it('are created with a greeting and two starters in their language', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const created = await h.call('POST', '/api/agents', {
      cookie,
      body: { name: 'Mina', purpose: 'Bakery', locale: 'en' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Mina',
      published: false,
      suspended: false,
      takesMessages: true,
      greeting: catalog('en').agent.greeting.replace('{name}', 'Mina'),
      starters: catalog('en').agent.starters,
      knowledge: [],
    });
    expect(created.body.slug).toMatch(/^[a-hj-km-np-z2-9]{10}$/u);
    const ko = await h.call('POST', '/api/agents', {
      cookie,
      body: { name: 'Mina', purpose: 'Bakery', locale: 'ko' },
    });
    expect(ko.body.greeting).toBe(catalog('ko').agent.greeting.replace('{name}', 'Mina'));
    expect(ko.body.starters).toHaveLength(2);
    expect(ko.body.slug).not.toBe(created.body.slug);
  });

  it('enforce every bound, counting code points, and clean control characters', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const create = (body: unknown) => h.call('POST', '/api/agents', { cookie, body });
    const ok = { purpose: 'p', locale: 'en' };
    expect((await create({ ...ok, name: '\u{1F600}'.repeat(LIMITS.nameChars) })).status).toBe(201);
    expect((await create({ ...ok, name: '\u{1F600}'.repeat(LIMITS.nameChars + 1) })).status).toBe(
      400,
    );
    expect((await create({ ...ok, name: '   ' })).status).toBe(400);
    expect(
      (await create({ ...ok, name: 'a', purpose: 'x'.repeat(LIMITS.purposeChars + 1) })).status,
    ).toBe(400);
    expect((await create({ ...ok, name: 'a', locale: 'fr' })).status).toBe(400);
    expect((await create({ ...ok, name: 7 })).status).toBe(400);
    const cleaned = await create({
      ...ok,
      name: ' A\u0000\u0007\n  B\t',
      purpose: 'one\r\n\r\n\r\n\r\ntwo\u0000x',
    });
    expect(cleaned.body.name).toBe('A B');
    expect(cleaned.body.purpose).toBe('one\n\ntwo x');
    expect((await create({ ...ok, name: 'third' })).status).toBe(201);
    expect((await create({ ...ok, name: 'fourth' })).status).toBe(409);
  });

  it('are updated, published, and hidden from visitors until published', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const agent = await makeAgent(h, cookie);
    expect((await h.call('GET', `/api/public/${agent.slug}`)).status).toBe(404);
    const patched = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: {
        greeting: 'Hello there',
        starters: ['One?', 'Two?', 'Three?', 'Four?'],
        accent: 'moss',
        takesMessages: false,
        name: 'Mina B',
      },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      greeting: 'Hello there',
      accent: 'moss',
      takesMessages: false,
      name: 'Mina B',
    });
    for (const bad of [
      { starters: ['a', 'b', 'c', 'd', 'e'] },
      { starters: [''] },
      { starters: ['x'.repeat(LIMITS.starterChars + 1)] },
      { accent: 'neon' },
      { takesMessages: 'yes' },
      { greeting: 'x'.repeat(LIMITS.greetingChars + 1) },
      { slug: 'other' },
      { published: true },
    ])
      expect(
        (await h.call('PATCH', `/api/agents/${agent.id}`, { cookie, body: bad })).status,
        JSON.stringify(bad),
      ).toBe(400);
    expect(ACCENTS).toContain(patched.body.accent);
    await publishAgent(h, cookie, agent.id);
    const visible = await h.call('GET', `/api/public/${agent.slug}`);
    expect(visible.body).toEqual({
      slug: agent.slug,
      name: 'Mina B',
      greeting: 'Hello there',
      starters: ['One?', 'Two?', 'Three?', 'Four?'],
      locale: 'en',
      accent: 'moss',
    });
    expect(
      (
        await h.call('PUT', `/api/agents/${agent.id}/published`, {
          cookie,
          body: { published: 'yes' },
        })
      ).status,
    ).toBe(400);
    const list = await h.call('GET', '/api/agents', { cookie });
    expect(list.body.agents).toHaveLength(1);
    expect(list.body.agents[0]).toMatchObject({
      id: agent.id,
      published: true,
      messagesToday: 0,
      unreadMessages: 0,
      knowledgeEntries: 0,
    });
  });

  it('are taken down by the operator and only by the operator', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const agent = await makeAgent(h, cookie);
    await publishAgent(h, cookie, agent.id);
    const url = `/api/operator/agents/${agent.slug}`;
    const withToken = (token: string, body: unknown = { suspended: true }) =>
      h.call('POST', url, { body, origin: false, headers: { authorization: `Bearer ${token}` } });
    expect((await withToken('wrong')).status).toBe(403);
    expect((await h.call('POST', url, { body: { suspended: true }, origin: false })).status).toBe(
      403,
    );
    expect((await withToken('operator-token-value', { suspended: 'x' })).status).toBe(400);
    expect((await withToken('operator-token-value')).body).toEqual({
      slug: agent.slug,
      suspended: true,
    });
    expect((await h.call('GET', `/api/public/${agent.slug}`)).status).toBe(404);
    expect((await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.suspended).toBe(true);
    expect(
      (
        await h.call('POST', '/api/operator/agents/zzzzzzzzzz', {
          body: { suspended: true },
          origin: false,
          headers: { authorization: 'Bearer operator-token-value' },
        })
      ).status,
    ).toBe(404);
    await withToken('operator-token-value', { suspended: false });
    expect((await h.call('GET', `/api/public/${agent.slug}`)).status).toBe(200);
    const off = harness({ operatorToken: undefined });
    expect(
      (
        await off.call('POST', url, {
          body: { suspended: true },
          origin: false,
          headers: { authorization: 'Bearer operator-token-value' },
        })
      ).status,
    ).toBe(404);
    expect(SECRET.length).toBeGreaterThan(31);
  });
});

describe('knowledge', () => {
  it('is added, read, replaced and removed', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const agent = await makeAgent(h, cookie);
    const base = `/api/agents/${agent.id}/knowledge`;
    const added = await h.call('POST', base, {
      cookie,
      body: { title: ' Hours ', text: 'Open  8 to 8.\n\n\n\nClosed Sunday.' },
    });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      title: 'Hours',
      chars: 'Open 8 to 8.\n\nClosed Sunday.'.length,
    });
    const detail = await h.call('GET', `${base}/${added.body.id}`, { cookie });
    expect(detail.body.text).toBe('Open 8 to 8.\n\nClosed Sunday.');
    const put = await h.call('PUT', `${base}/${added.body.id}`, {
      cookie,
      body: { title: 'Hours 2', text: 'New text' },
    });
    expect(put.body).toMatchObject({ title: 'Hours 2', chars: 8 });
    expect(
      (await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.knowledge,
    ).toHaveLength(1);
    expect((await h.call('DELETE', `${base}/${added.body.id}`, { cookie })).status).toBe(200);
    expect((await h.call('GET', `${base}/${added.body.id}`, { cookie })).status).toBe(404);
    for (const bad of [
      { title: '', text: 'x' },
      { title: 'x', text: '' },
      { title: 'x'.repeat(121), text: 'x' },
      { title: 'x', text: 'x'.repeat(LIMITS.knowledgeChars + 1) },
      {},
    ])
      expect(
        (await h.call('POST', base, { cookie, body: bad })).status,
        JSON.stringify(bad).slice(0, 40),
      ).toBe(400);
  });

  it('is capped in entries and in characters', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const agent = await makeAgent(h, cookie);
    const base = `/api/agents/${agent.id}/knowledge`;
    for (let i = 0; i < 5; i += 1)
      expect(
        (await h.call('POST', base, { cookie, body: { title: `t${i}`, text: 'y'.repeat(60_000) } }))
          .status,
      ).toBe(201);
    const over = await h.call('POST', base, { cookie, body: { title: 'more', text: 'y' } });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('limit_reached');
  });

  it('is imported from a page, behind its own limiter, and refused for private addresses', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    const agent = await makeAgent(h, cookie);
    const base = `/api/agents/${agent.id}/knowledge`;
    h.pages.set('https://shop.example.com/about', {
      body: `<html><head><title>About us</title></head><body><p>${'We bake fresh bread every morning. '.repeat(5)}</p></body></html>`,
    });
    const imported = await h.call('POST', base, {
      cookie,
      body: { url: 'https://shop.example.com/about' },
    });
    expect(imported.status).toBe(201);
    expect(imported.body).toMatchObject({
      title: 'About us',
      sourceUrl: 'https://shop.example.com/about',
    });
    const refused = await h.call('POST', base, { cookie, body: { url: 'http://127.0.0.1/' } });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('import_failed');
    expect(h.fetched).toEqual(['https://shop.example.com/about']);
    expect(
      (await h.call('POST', base, { cookie, body: { url: 'https://missing.example.com/' } })).body
        .error.code,
    ).toBe('import_failed');
    h.limited.add('import');
    expect(
      (await h.call('POST', base, { cookie, body: { url: 'https://shop.example.com/about' } })).body
        .error.code,
    ).toBe('rate_limited');
  });
});

describe('isolation', () => {
  it('answers not_found for another owner’s agent on every route', async () => {
    const h = harness();
    const owner = await h.signIn('a@x.com');
    h.clock.now += 61_000;
    const stranger = await h.signIn('b@x.com');
    const agent = await makeAgent(h, owner);
    await publishAgent(h, owner, agent.id);
    const entry = await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie: owner,
      body: { title: 't', text: 'x' },
    });
    const id = agent.id;
    const routes: [string, string, unknown?][] = [
      ['GET', `/api/agents/${id}`],
      ['PATCH', `/api/agents/${id}`, { name: 'x' }],
      ['DELETE', `/api/agents/${id}`],
      ['PUT', `/api/agents/${id}/published`, { published: false }],
      ['POST', `/api/agents/${id}/knowledge`, { title: 't', text: 'x' }],
      ['POST', `/api/agents/${id}/knowledge`, { url: 'https://shop.example.com/' }],
      ['GET', `/api/agents/${id}/knowledge/${entry.body.id}`],
      ['PUT', `/api/agents/${id}/knowledge/${entry.body.id}`, { title: 't', text: 'x' }],
      ['DELETE', `/api/agents/${id}/knowledge/${entry.body.id}`],
      ['GET', `/api/agents/${id}/messages`],
      ['PUT', `/api/agents/${id}/messages/m1/read`, {}],
      ['DELETE', `/api/agents/${id}/messages/m1`],
      ['GET', `/api/agents/${id}/conversations`],
      ['GET', `/api/agents/${id}/conversations/c1`],
      ['POST', `/api/agents/${id}/try`, { text: 'hi' }],
    ];
    for (const [method, path, body] of routes) {
      const r = await h.call(method, path, {
        cookie: stranger,
        ...(body === undefined ? {} : { body }),
      });
      expect(r.status, `${method} ${path}`).toBe(404);
      expect(r.body.error.code).toBe('not_found');
    }
    expect((await h.call('GET', '/api/agents', { cookie: stranger })).body.agents).toEqual([]);
    const intact = await h.call('GET', `/api/agents/${id}`, { cookie: owner });
    expect(intact.body.name).toBe('Mina');
    expect(intact.body.knowledge).toHaveLength(1);
    expect(h.platform.state.putCalls).toBe(0);
  });

  it('answers signed_out for the owner’s routes without a session', async () => {
    const h = harness();
    for (const [method, path] of [
      ['GET', '/api/agents'],
      ['POST', '/api/agents'],
      ['DELETE', '/api/account'],
      ['GET', '/api/agents/x'],
    ] as const)
      expect(
        (await h.call(method, path, method === 'GET' || method === 'DELETE' ? {} : { body: {} }))
          .body.error.code,
      ).toBe('signed_out');
  });
});

describe('deleting an account', () => {
  it('removes agents, knowledge, conversations, turns, left messages, codes and sessions, and nothing of others', async () => {
    const h = harness();
    const cookie = await h.signIn('a@x.com');
    h.clock.now += 61_000;
    const keep = await h.signIn('keep@x.com');
    const agent = await makeAgent(h, cookie);
    const other = await makeAgent(h, keep, { name: 'Other' });
    await publishAgent(h, cookie, agent.id);
    await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { title: 't', text: 'some text' },
    });
    h.platform.state.script = () => [
      {
        calls: [{ name: 'leave_message', arguments: { contact: 'jo@x.com', note: 'please call' } }],
      },
      { output: 'Done.' },
    ];
    const said = await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'Hello' },
    });
    await h.call('GET', `/api/turns/${said.body.id}`);
    const decided = await h.call('POST', `/api/turns/${said.body.id}/decision`, {
      body: { approve: true },
    });
    expect(decided.body.status).toBe('done');
    expect(count(h, 'left_messages')).toBe(1);
    const gone = await h.call('DELETE', '/api/account', { cookie });
    expect(gone.status).toBe(200);
    expect(gone.headers.get('set-cookie')).toContain('Max-Age=0');
    // A report, and the address, name and greeting of a deleted agent for thirty days, are kept for reports.
    for (const table of TABLES.filter((name) => !['reports', 'gone_agents'].includes(name))) {
      const rows = JSON.stringify(h.db.prepare(`SELECT * FROM ${table}`).all());
      for (const needle of ['a@x.com', agent.id, agent.slug, 'some text', 'please call', 'Hello'])
        expect(rows, `${table} still holds ${needle}`).not.toContain(needle);
    }
    expect((await h.call('GET', '/api/agents', { cookie })).body.error.code).toBe('signed_out');
    expect((await h.call('GET', `/api/agents/${other.id}`, { cookie: keep })).status).toBe(200);
    expect((await h.call('GET', `/api/turns/${said.body.id}`)).status).toBe(404);
    expect(DAY).toBeGreaterThan(0);
  });
});
