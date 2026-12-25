import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PAGE_WORK, extractHtml } from '@robota-sdk/service-kit';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { LIMITS } from '../../shared/contract';
import {
  DECLINED_ANSWER,
  ENOUGH_READ,
  SEARCH_CHARS_PER_ANSWER,
  answerSearch,
  INCOMPLETE_ANSWER,
  buildInput,
  instructions,
  sentAnswer,
  validContact,
} from '../agent';
import { MAX_REPLY_CHARS } from '../chat';
import { MAX_RESULT_CHARS, search } from '../knowledge';
import { importPage } from '../importer';
import { isReservedName } from '../names';
import {
  START,
  harness,
  makeAgent,
  newTurnId,
  publishAgent,
  type IHarness,
  type TAny,
} from './helpers';
import {
  ESTIMATED_TURN_UNITS,
  NETWORK_UNIT_SHARE,
  OWNER_UNIT_SHARE,
  RESERVE_CAP_UNITS,
  STALE_TURN_MS,
  TRYOUTS_PER_NETWORK_DAY,
  createStore,
} from '../store';

const DAY = 86_400_000;
const OPERATOR = { authorization: 'Bearer operator-token-value' };
const count = (h: IHarness, table: string) =>
  (h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
/** Reads a page and says what that cost, in the units its budget is kept in. */
const measured = (html: string) => {
  const budget = { left: PAGE_WORK };
  const { text } = extractHtml(html, 60_000, budget);
  return { text, work: PAGE_WORK - budget.left };
};

describe('a page cannot run the Worker out of memory', () => {
  const table = (header: number, rows: number) =>
    `<title>t</title><table><tr><th>${'a'.repeat(header)}</th></tr>${'<tr><td>x'.repeat(rows)}</table>`;

  it('stops building text once it passes the limit of an entry', () => {
    const html = table(50_000, 5_000);
    expect(html.length).toBeLessThan(100_000);
    const { text, work } = measured(html);
    expect(text.length).toBeLessThanOrEqual(60_000 + 2_000);
    expect(work).toBeLessThanOrEqual(3 * html.length);
  });

  it('caps a heading that is repeated in front of each row', () => {
    const { text } = extractHtml(table(500, 3), 60_000);
    const rows = text.split('\n').slice(1);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toBe(`${'a'.repeat(60)}: x`);
  });

  it('repeats headings only in tables small enough for it to help', () => {
    const small = extractHtml(table(5, 10), 60_000).text.split('\n');
    expect(small[1]).toBe('aaaaa: x');
    const large = extractHtml(table(5, 400), 60_000).text.split('\n');
    expect(large[1]).toBe('x');
    expect(large).toHaveLength(401);
  });

  it('imports a page that is over the limit as cut, in a bounded text', async () => {
    const page = `<html><head><title>Big</title></head><body>${table(40_000, 2_000)}${'<p>words and more words </p>'.repeat(3_000)}</body></html>`;
    const got = await importPage(
      'https://shop.example.com/big',
      async () => new Response(page, { headers: { 'content-type': 'text/html' } }),
      'agent',
    );
    expect(got.cut).toBe(true);
    expect([...got.text].length).toBeLessThanOrEqual(LIMITS.knowledgeChars);
  });
});

describe('sign-in cannot be stopped for everyone', () => {
  const ask = (h: IHarness, email: string, headers: Record<string, string> = {}) =>
    h.call('POST', '/api/session/code', { body: { email, locale: 'en' }, headers });
  const refuse = (code: string) => () => {
    throw Object.assign(new Error('refused'), { code });
  };

  it('counts the codes one network asks for over all addresses, forty a day, and says so openly', async () => {
    const h = harness();
    for (let i = 0; i < 40; i += 1) {
      h.clock.now += 61_000;
      expect(
        (await ask(h, `made-up-${i}@x.com`, { 'cf-connecting-ip': '203.0.113.7' })).status,
      ).toBe(202);
    }
    expect(h.mails).toHaveLength(40);
    h.clock.now += 61_000;
    // Whichever address is named, the answer is the same and names no address.
    for (const email of ['made-up-1@x.com', 'brand-new@x.com']) {
      const refused = await ask(h, email, { 'cf-connecting-ip': '203.0.113.7' });
      expect(refused.status).toBe(429);
      expect(refused.body.error.code).toBe('codes_daily_limit');
    }
    expect(h.mails).toHaveLength(40);
    expect((await ask(h, 'real@x.com', { 'cf-connecting-ip': '198.51.100.1' })).status).toBe(202);
    expect(h.mails).toHaveLength(41);
    h.clock.now += DAY;
    await ask(h, 'again@x.com', { 'cf-connecting-ip': '203.0.113.7' });
    expect(h.mails).toHaveLength(42);
  });

  it('does not give the count back when the recipient was refused', async () => {
    const h = harness({ send: async () => refuse('E_RECIPIENT_NOT_ALLOWED')() });
    const r = await ask(h, 'nobody@x.com');
    expect(r.status).toBe(202);
    const days = h.db.prepare('SELECT SUM(count) AS n FROM code_days').get() as { n: number };
    expect(days.n).toBeGreaterThan(0);
    expect(count(h, 'codes')).toBe(0);
  });

  it('gives the count back only when the service itself could not send', async () => {
    const h = harness({ send: async () => refuse('E_INTERNAL_SERVER_ERROR')() });
    const r = await ask(h, 'a@x.com');
    expect(r.status).toBe(503);
    const days = h.db.prepare('SELECT SUM(count) AS n FROM code_days').get() as { n: number };
    expect(days.n).toBe(0);
  });

  it('keeps the first code valid when the mail of a second is refused', async () => {
    let fail = false;
    const h = harness({
      send: async (mail) => {
        if (fail) refuse('E_INTERNAL_SERVER_ERROR')();
        h.mails.push(mail);
      },
    });
    const first = await ask(h, 'a@x.com');
    const code = /\b(\d{6})\b/u.exec(h.mails[0]?.subject ?? '')?.[1];
    h.clock.now += 61_000;
    fail = true;
    expect((await ask(h, 'a@x.com')).status).toBe(503);
    const opened = await h.call('POST', '/api/session', {
      body: { email: 'a@x.com', code, requestId: first.body.requestId },
    });
    expect(opened.status).toBe(200);
  });

  it('answers the same for an address with and without an account when sign-up is closed and mail fails', async () => {
    const h = harness({ signUp: false, send: async () => refuse('E_INTERNAL_SERVER_ERROR')() });
    h.db.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'owner@x.com', 1)").run();
    const known = await ask(h, 'owner@x.com');
    const unknown = await ask(h, 'stranger@x.com');
    expect(known.status).toBe(unknown.status);
    expect(Object.keys(known.body)).toEqual(Object.keys(unknown.body));
  });
});

describe('reports in bulk', () => {
  async function setup() {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie);
    await publishAgent(h, cookie, agent.id);
    h.mails.length = 0;
    const report = (ip: string, slug = agent.slug, detail = 'x') =>
      h.call('POST', `/api/public/${slug}/reports`, {
        body: { reason: 'other', detail },
        headers: { 'cf-connecting-ip': ip },
      });
    return { h, cookie, agent, report };
  }

  it('keeps at most three a day from one network for an agent, and mails one', async () => {
    const { h, report } = await setup();
    for (let i = 0; i < 6; i += 1) expect((await report('203.0.113.1')).status).toBe(202);
    expect(count(h, 'reports')).toBe(3);
    expect(h.mails).toHaveLength(1);
    expect((await report('203.0.113.2')).status).toBe(202);
    expect(count(h, 'reports')).toBe(4);
    expect(h.mails).toHaveLength(2);
    h.clock.now += DAY;
    await report('203.0.113.1');
    expect(count(h, 'reports')).toBe(5);
  });

  it('keeps at most twenty a day from one network over all agents', async () => {
    const { h, cookie, report } = await setup();
    const slugs: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const other = await makeAgent(h, cookie, { name: `Other ${i}` }).catch(() => undefined);
      if (other) {
        await publishAgent(h, cookie, other.id);
        slugs.push(other.slug);
      }
    }
    const neighbour = await h.signIn('neighbour@x.com').catch(() => '');
    expect(neighbour).toBeDefined();
    const agents = [...slugs];
    for (let i = 0; i < 40; i += 1) await report('203.0.113.9', agents[i % agents.length]);
    expect(count(h, 'reports')).toBeLessThanOrEqual(20);
    expect(count(h, 'reports')).toBeGreaterThan(5);
  });

  it('says in the last mail of a day for an agent that more wait in the list', async () => {
    const { h, report } = await setup();
    for (let i = 0; i < 10; i += 1) await report(`203.0.113.${i + 10}`);
    expect(h.mails).toHaveLength(10);
    expect(h.mails[9]?.text).toMatch(/more (reports )?wait in the list/iu);
    expect(h.mails[8]?.text).not.toMatch(/wait in the list/iu);
    await report('203.0.113.99');
    expect(h.mails).toHaveLength(10);
    expect(count(h, 'reports')).toBe(11);
  });

  it('lists the reports of one agent', async () => {
    const { h, cookie, agent, report } = await setup();
    const other = await makeAgent(h, cookie, { name: 'Other' });
    await publishAgent(h, cookie, other.id);
    await report('203.0.113.1', agent.slug, 'one');
    await report('203.0.113.1', other.slug, 'two');
    const list = await h.call('GET', `/api/operator/reports?agent=${other.slug}`, {
      origin: false,
      headers: OPERATOR,
    });
    expect(list.body.reports.map((entry: TAny) => entry.detail)).toEqual(['two']);
    const all = await h.call('GET', '/api/operator/reports', { origin: false, headers: OPERATOR });
    expect(all.body.reports).toHaveLength(2);
  });
});

describe('giving a message back', () => {
  async function setup() {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie);
    await publishAgent(h, cookie, agent.id);
    h.mails.length = 0;
    let n = 0;
    const say = (ip = '203.0.113.5') => {
      n += 1;
      return h.call('POST', `/api/public/${agent.slug}/messages`, {
        body: { text: `m${n}`, turnId: newTurnId() },
        headers: { 'cf-connecting-ip': ip },
      });
    };
    const today = (table: string) =>
      (h.db.prepare(`SELECT COALESCE(SUM(messages), 0) AS n FROM ${table}`).get() as { n: number })
        .n;
    return { h, cookie, agent, say, today };
  }

  it('is not done for a card left to lapse, nor for an empty answer', async () => {
    const { h, say, today } = await setup();
    h.platform.state.script = () => [{ fail: 'expired' }];
    const lapsed = await say();
    await h.call('GET', `/api/turns/${lapsed.body.id}`);
    expect(today('visitor_daily')).toBe(1);
    h.platform.state.script = () => [{ output: '  ' }];
    const empty = await say();
    await h.call('GET', `/api/turns/${empty.body.id}`);
    expect(today('visitor_daily')).toBe(2);
    expect(today('daily')).toBe(2);
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(0);
  });

  it('is done for what the service or its model failed at, five a day for a network and an agent', async () => {
    const { h, say, today } = await setup();
    h.platform.state.script = () => [{ fail: 'failed', reason: 'agent.run/model-server-error' }];
    for (let i = 0; i < 8; i += 1) await h.call('GET', `/api/turns/${(await say()).body.id}`);
    // Eight turns failed; five were given back and three stay counted.
    expect(today('visitor_daily')).toBe(3);
    expect(today('daily')).toBe(3);
    const other = await say('198.51.100.1');
    await h.call('GET', `/api/turns/${other.body.id}`);
    expect(today('visitor_daily')).toBe(3 + 0 + 0 + 1 - 1);
  });

  it('does not tell the operator for ten lapsed cards or one turn read ten times', async () => {
    const { h, say } = await setup();
    h.platform.state.script = () => [{ fail: 'expired' }];
    for (let i = 0; i < 12; i += 1) await h.call('GET', `/api/turns/${(await say()).body.id}`);
    h.platform.state.script = () => [{ fail: 'failed', reason: 'agent.run/model-server-error' }];
    const one = await say('198.51.100.2');
    await Promise.all(Array.from({ length: 12 }, () => h.call('GET', `/api/turns/${one.body.id}`)));
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(0);
    const row = h.db.prepare("SELECT value FROM meta WHERE key = 'failures_in_row'").get() as TAny;
    expect(Number(row.value)).toBe(1);
  });

  it('repeats the mail of a cause that went on, once a day', async () => {
    const { h, say } = await setup();
    h.platform.state.script = () => [{ fail: 'failed', reason: 'agent.run/model-billing' }];
    for (let day = 0; day < 3; day += 1) {
      for (let i = 0; i < 2; i += 1) await h.call('GET', `/api/turns/${(await say()).body.id}`);
      h.clock.now += DAY;
    }
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(3);
  });
});

describe('a network trying out many agents', () => {
  it('is counted too, for all agents', () => {
    const { sql, db } = nodeSql();
    const store = createStore(sql);
    const agents: string[] = [];
    for (const n of [1, 2, 3, 4]) {
      db.exec(
        `INSERT INTO users (id, email, created_at, key) VALUES ('u${n}', 'u${n}@x.com', 1, 'k${n}')`,
      );
      const made = store.createAgent(
        `u${n}`,
        {
          id: `a${n}`,
          slug: `abcdefghj${n}`,
          name: 'n',
          purpose: 'p',
          greeting: 'g',
          starters: [],
          locale: 'en',
          accent: 'ink',
          takesMessages: true,
          timeZone: 'UTC',
        },
        START,
      );
      expect(made.kind).toBe('ok');
      agents.push(`a${n}`);
    }
    let refused = -1;
    for (let i = 0; i < TRYOUTS_PER_NETWORK_DAY + 5; i += 1) {
      const result = store.beginTurn({
        agentId: agents[i % agents.length] ?? '',
        newConversationId: `c${i}`,
        turnId: `t${i}`.padEnd(22, 'x'),
        text: 'x',
        tryout: true,
        net: 'same-network',
        now: START,
      });
      if (result.kind !== 'ok' && refused < 0) refused = i;
    }
    expect(refused).toBe(TRYOUTS_PER_NETWORK_DAY);
    const other = store.beginTurn({
      agentId: 'a1',
      newConversationId: 'c-other',
      turnId: 'tother'.padEnd(22, 'x'),
      text: 'x',
      tryout: true,
      net: 'another-network',
      now: START,
    });
    expect(other.kind).toBe('ok');
  });
});

describe('names', () => {
  it.each([
    'Robot Academy',
    'My Robot Assistant',
    'Robo Taxi',
    '\uB85C\uBCF4\uD0C0\uC6B4',
    'Roboto',
    'Robotics Club',
    'Ro Bota Tours',
  ])('lets an ordinary name through: %s', (name) => expect(isReservedName(name)).toBe(false));

  it.each([
    'Robota',
    'ROBOTA support',
    'Ro\u200Bbota',
    'Rob\u043eta',
    'Robo\u0442a',
    '\u0280\u1D0F\u0299\u1D0F\u1D1B\u1D00',
    'R\u00F6b\u00F3ta',
    'r o b o t a',
    'R.o.b.o.t.a',
    'R0b0ta',
    '\uFF32\uFF4F\uFF42\uFF4F\uFF54\uFF41',
    '\uB85C\uBCF4\uD0C0',
    '\uB85C\u318D\uBCF4\uD0C0',
    '\uB85C \uBCF4 \uD0C0',
    'Desk guide',
    'DESK  GUIDE',
    'D\u0435sk guide',
    'Front Desk guide',
    'Front Desk \uC548\uB0B4',
    '\uD504\uB7F0\uD2B8 \uB370\uC2A4\uD06C \uC548\uB0B4',
    '\uB370\uC2A4\uD06C \uC548\uB0B4',
  ])('refuses a copy: %s', (name) => expect(isReservedName(name)).toBe(true));

  it('lets the guide agents keep their own names, and checks a name only when it changes', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    expect(isReservedName('Front Desk guide', { allowGuides: true })).toBe(false);
    expect(isReservedName('Robota', { allowGuides: true })).toBe(true);
    // A name that is unchanged is not checked again: an old agent keeps the name it was allowed.
    h.db.prepare("UPDATE agents SET name = 'Robota Legacy' WHERE id = ?").run(agent.id);
    const same = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { name: 'Robota Legacy', purpose: 'p' },
    });
    expect(same.status).toBe(200);
    const changed = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { name: 'Robota Support' },
    });
    expect(changed.body.error.code).toBe('name_reserved');
  });
});

describe('restoring with the undo bookmark', () => {
  it('takes the bookmark behind the same two steps', async () => {
    const calls: TAny[] = [];
    const h = harness({
      restore: async (target) => {
        calls.push(target);
        return { undo: 'bookmark-after' };
      },
    });
    const op = (body: unknown) =>
      h.call('POST', '/api/operator/restore', { origin: false, headers: OPERATOR, body });
    const plan = await op({ undo: 'bookmark-before.01' });
    expect(plan.body).toMatchObject({
      restored: false,
      confirm: 'restore all data with bookmark bookmark-before.01',
    });
    expect(calls).toEqual([]);
    const done = await op({ undo: 'bookmark-before.01', confirm: plan.body.confirm });
    expect(done.body).toEqual({ restored: true, undo: 'bookmark-after' });
    expect(calls).toEqual([{ bookmark: 'bookmark-before.01' }]);
    expect((await op({ undo: 'not a bookmark!' })).status).toBe(400);
    expect((await op({ undo: 'x', to: new Date(START - 3_600_000).toISOString() })).status).toBe(
      400,
    );
  });
});

describe('reports after the fact', () => {
  async function setup() {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    const report = (slug = agent.slug) =>
      h.call('POST', `/api/public/${slug}/reports`, { body: { reason: 'other', detail: 'x' } });
    return { h, cookie, agent, report };
  }

  it('run from when the agent stopped being public, not from when it was published', async () => {
    const { h, cookie, agent, report } = await setup();
    h.clock.now += 5 * DAY;
    await h.call('PUT', `/api/agents/${agent.id}/published`, {
      cookie,
      body: { published: false },
    });
    h.clock.now += 20 * DAY;
    expect((await report()).status).toBe(202);
    h.clock.now += 11 * DAY;
    expect((await report()).status).toBe(404);
  });

  it('run from a takedown by the operator too', async () => {
    const { h, agent, report } = await setup();
    h.clock.now += 5 * DAY;
    await h.call('POST', `/api/operator/agents/${agent.slug}`, {
      origin: false,
      headers: OPERATOR,
      body: { suspended: true },
    });
    h.clock.now += 20 * DAY;
    expect((await report()).status).toBe(202);
  });

  it('keep a deleted agent’s address, name, greeting and owner for thirty days for reports and takedown', async () => {
    const { h, cookie, agent, report } = await setup();
    await h.call('DELETE', `/api/agents/${agent.id}`, { cookie });
    h.clock.now += 20 * DAY;
    expect((await report()).status).toBe(202);
    const listed = await h.call('GET', '/api/operator/reports', {
      origin: false,
      headers: OPERATOR,
    });
    expect(listed.body.reports[0]).toMatchObject({ slug: agent.slug, agentName: 'Mina' });
    const down = await h.call('POST', `/api/operator/agents/${agent.slug}`, {
      origin: false,
      headers: OPERATOR,
      body: { suspended: true, owner: true },
    });
    expect(down.status).toBe(200);
    h.clock.now += 11 * DAY;
    h.deps.store.sweep(h.clock.now);
    expect((await report()).status).toBe(404);
    expect(count(h, 'gone_agents')).toBe(0);
  });

  it('let a takedown of an owner outlive deleting the account', async () => {
    const { h, cookie, agent } = await setup();
    await h.call('POST', `/api/operator/agents/${agent.slug}`, {
      origin: false,
      headers: OPERATOR,
      body: { suspended: true, owner: true },
    });
    await h.call('DELETE', '/api/account', { cookie });
    h.clock.now += 61_000;
    const again = await h.signIn('owner@x.com');
    const fresh = await makeAgent(h, again, { name: 'Fresh' });
    await publishAgent(h, again, fresh.id);
    expect((await h.call('GET', `/api/public/${fresh.slug}`)).status).toBe(404);
    expect(JSON.stringify(h.db.prepare('SELECT * FROM owner_holds').all())).not.toContain(
      'owner@x.com',
    );
    const ownerId = (h.db.prepare('SELECT owner_id FROM owner_holds').get() as TAny).owner_id;
    await h.call('POST', `/api/operator/owners/${ownerId}`, {
      origin: false,
      headers: OPERATOR,
      body: { suspended: false },
    });
    expect((await h.call('GET', `/api/public/${fresh.slug}`)).status).toBe(200);
  });
});

describe('a way to reach the visitor', () => {
  it.each([
    'kakao: minji92',
    'minji_92 on kakao',
    '\uCE74\uD1A1 minji_92',
    '+49 151 2345678',
    'minji at naver dot com',
    'jo@x.com',
    '010-1234-5678',
    '@minji_92',
    'room 3',
    '\uFF10\uFF11\uFF10-\uFF11\uFF12\uFF13\uFF14-\uFF15\uFF16\uFF17\uFF18',
    'https://example.com/jo',
    'jo at example dot com',
    'line: jo-shop',
    'instagram @jo.shop',
  ])('is accepted: %s', (contact) => expect(validContact(contact)).toBe(true));

  it.each([
    'not provided',
    'Not Provided.',
    '\uC5C6\uC74C',
    '\uBAA8\uB984',
    'n/a',
    'none',
    '-',
    'unknown',
    '',
  ])('is refused: %s', (contact) => expect(validContact(contact)).toBe(false));
});

describe('the script sites embed', () => {
  it('goes through the Worker, so https is kept and the security header is sent', () => {
    const config = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8');
    expect(config).toContain('"/embed.js"');
  });
});

describe('a table is read without stating what it does not say', () => {
  const lines = (html: string) => extractHtml(html).text.split('\n');
  const head = (cells: string) => `<tr>${cells}</tr>`;

  it('puts the header words before the values of a plain table', () => {
    expect(
      lines(
        '<table><tr><th>Course</th><th>Price</th></tr><tr><td>1</td><td>40,000</td></tr></table>',
      ),
    ).toEqual(['Course | Price', 'Course: 1 | Price: 40,000']);
  });

  it('writes plain lines when a heading row stands in the middle of the table', () => {
    const out = lines(
      `<table>${head('<th>Lunch</th><th>Price</th>')}${head('<td>Steak</td><td>12</td>')}${head('<th>Dinner</th><th>Price</th>')}${head('<td>Fish</td><td>15</td>')}</table>`,
    );
    expect(out).toEqual(['Lunch | Price', 'Steak | 12', 'Dinner | Price', 'Fish | 15']);
  });

  it('names a row by a heading cell that starts it', () => {
    const out = lines(
      `<table>${head('<th></th><th>Lunch</th><th>Dinner</th>')}${head('<th>Steak</th><td>12</td><td>15</td>')}</table>`,
    );
    expect(out[1]).toBe('Steak | Lunch: 12 | Dinner: 15');
  });

  it('writes a merged cell in every place it covers, so nothing after it moves', () => {
    const out = lines(
      `<table>${head('<th>Doctor</th><th>Time</th><th>Mon</th><th>Tue</th>')}${head('<td rowspan=2>Kim</td><td>am</td><td>open</td><td>closed</td>')}${head('<td>pm</td><td>closed</td><td>open</td>')}</table>`,
    );
    expect(out.slice(1)).toEqual(['Kim | am | open | closed', 'Kim | pm | closed | open']);
    const along = lines(
      `<table>${head('<th>Time</th><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th>')}${head('<td>pm</td><td colspan=3>open</td><td>closed</td>')}</table>`,
    );
    expect(along[1]).toBe('pm | open | open | open | closed');
  });

  it('puts heading words only before a table with exactly one heading row, the first', () => {
    const subtotal = lines(
      `<table>${head('<th>Item</th><th>Price</th>')}${head('<td>Nights</td><td>$180</td>')}${head('<th>Subtotal</th><th>$180</th>')}${head('<td>City tax</td><td>$5</td>')}</table>`,
    );
    expect(subtotal.join('\n')).not.toMatch(/Subtotal: City/u);
    expect(subtotal[3]).toBe('City tax | $5');
    const remark = lines(
      `<table>${head('<th>Day</th><th>Hours</th>')}${head('<td>Tue</td><td>9-18</td>')}${head('<th colspan=2>Closed in August</th>')}${head('<td>Sat</td><td>10-14</td>')}</table>`,
    );
    expect(remark.join('\n')).not.toMatch(/Closed in August: Sat/u);
    const single = lines(
      `<table>${head('<th>Item</th><th>Price</th>')}${head('<td>Tea</td><td>3</td>')}</table>`,
    );
    expect(single[1]).toBe('Item: Tea | Price: 3');
  });

  it('leaves the header words out when the table does not fit', () => {
    // A merged cell below the header, two header rows, and a row that is not as wide as the table.
    for (const html of [
      `<table>${head('<th>A</th><th>B</th>')}${head('<td rowspan=2>x</td><td>1</td>')}${head('<td>2</td>')}</table>`,
      `<table>${head('<th>Menu</th><th></th>')}${head('<th>Item</th><th>Price</th>')}${head('<td>Tea</td><td>3</td>')}</table>`,
      `<table>${head('<th>A</th><th>B</th>')}${head('<td>only</td>')}</table>`,
      `<table>${head('<th>A</th><th>B</th>')}${head('<td colspan=2>both</td>')}</table>`,
    ])
      for (const line of lines(html).slice(1)) expect(line).not.toMatch(/[A-Za-z]+: /u);
  });

  it('keeps a caption as a line and reads a table inside another as its own', () => {
    expect(
      lines('<table><caption>Prices</caption><tr><th>A</th></tr><tr><td>1</td></tr></table>')[0],
    ).toBe('Prices');
    const nested = lines(
      '<table><tr><td>Intro<table><tr><th>A</th></tr><tr><td>1</td></tr></table>after</td></tr></table>',
    );
    expect(nested).toContain('A: 1');
    expect(nested.indexOf('Intro')).toBeLessThan(nested.indexOf('A: 1'));
  });
});

describe('prices are kept apart', () => {
  const text = (html: string) => extractHtml(html).text;

  it.each([
    ['<p>$9<sup>99</sup></p>', '$9 99'],
    ['<p>40,000<sup>1</sup></p>', '40,000 1'],
    ['<p>9<small>99</small></p>', '9 99'],
  ])('sets %s apart', (html, expected) => expect(text(html)).toBe(expected));

  it('drops crossed-out text before a price and marks it elsewhere', () => {
    expect(text('<p><s>50,000</s>35,000\uC6D0</p>')).toBe('35,000\uC6D0');
    expect(text('<p>Was <del>50 dollars</del> only a sale</p>')).toBe(
      'Was (before: 50 dollars) only a sale',
    );
  });

  it('puts no space between a digit and the mark beside it, nor before an address sign', () => {
    expect(text('<p>$9.<sup>99</sup></p>')).toBe('$9.99');
    expect(text('<p><b>jo</b><i>@x.com</i></p>')).toBe('jo@x.com');
    expect(text('<p>a<sup>1</sup>,5</p>')).toBe('a 1,5');
  });
});

describe('a long answer in the history', () => {
  it('keeps the end of the latest answer, where a cut answer stopped', () => {
    const reply = `${'a'.repeat(3_000)} THE END`;
    const input = buildInput([{ text: 'q', reply, events: [] }], 'go on');
    expect(input).toContain('THE END');
    expect(input).not.toContain('a'.repeat(1_600));
    const older = buildInput(
      [
        { text: 'q', reply, events: [] },
        { text: 'q2', reply: 'short', events: [] },
      ],
      'next',
    );
    expect(older).not.toContain('THE END');
  });
});

describe('large knowledge', () => {
  const passages = (count: number) =>
    Array.from(
      { length: count },
      (_, at) => `Item ${at} of the garden shop costs ${at + 1} coins.`,
    );
  const entries = [
    {
      id: 'e1',
      title: 'Garden',
      text: passages(80)
        .map((line) => `${line} ${'filler '.repeat(60)}`)
        .join('\n\n'),
    },
  ];

  it('returns up to fifteen matching passages within the limit and says how many are left out', () => {
    const found = search(entries, 'garden shop costs coins');
    expect(found.hits.length).toBeGreaterThan(5);
    expect(found.hits.length).toBeLessThanOrEqual(15);
    expect(found.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS + 100);
    const left = /(\d+) more passages? match/u.exec(found.text);
    expect(left).not.toBeNull();
    expect(Number(left?.[1]) + found.hits.length).toBeGreaterThan(found.hits.length);
  });

  it('says nothing about more when everything that matches is shown', () => {
    const small = [{ id: 'e2', title: 'Hours', text: 'We open at eight. '.repeat(900) }];
    const found = search(
      [...small, ...entries]
        .filter((entry) => entry.id === 'e1')
        .slice(0, 0)
        .concat(
          Array.from({ length: 3 }, (_, at) => ({
            id: `s${at}`,
            title: `Bakery ${at}`,
            text: `${'x '.repeat(5_000)} unique${at}`,
          })),
        ),
      'unique1',
    );
    expect(found.text).not.toMatch(/more passages? match/u);
  });
});

describe('texts beside the tool calls', () => {
  const SEARCH = (query: string) => ({ name: 'search_knowledge', arguments: { query } });
  const LEAVE = (args: Record<string, unknown>) => ({ name: 'leave_message', arguments: args });
  async function setup() {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    const say = (text: string) =>
      h.call('POST', `/api/public/${agent.slug}/messages`, { body: { text, turnId: newTurnId() } });
    const read = (id: string) => h.call('GET', `/api/turns/${id}`);
    const decide = (id: string, body: unknown) =>
      h.call('POST', `/api/turns/${id}/decision`, { body });
    return { h, say, read, decide };
  }

  it('drops what was written beside a card the visitor declined', async () => {
    const { h, say, read, decide } = await setup();
    h.platform.state.script = () => [
      {
        text: 'I am sending this to the owner now.',
        calls: [LEAVE({ name: 'Jo', contact: 'jo@x.com', note: 'call me' })],
      },
      { output: 'Understood, nothing was sent.' },
    ];
    const sent = await say('tell the owner');
    const held = await read(sent.body.id);
    expect(held.body.status).toBe('confirm');
    await decide(sent.body.id, { callId: held.body.draft.callId, approve: false });
    const done = await read(sent.body.id);
    expect(done.body.reply).toBe('Understood, nothing was sent.');
  });

  it('keeps what was written beside a card the visitor sent', async () => {
    const { h, say, read, decide } = await setup();
    h.platform.state.script = () => [
      {
        text: 'Here is the message for the owner.',
        calls: [LEAVE({ name: 'Jo', contact: 'jo@x.com', note: 'call me' })],
      },
      { output: 'It is passed on.' },
    ];
    const sent = await say('tell the owner');
    const held = await read(sent.body.id);
    await decide(sent.body.id, {
      callId: held.body.draft.callId,
      approve: true,
      name: 'Jo',
      contact: 'jo@x.com',
      note: 'call me',
    });
    const done = await read(sent.body.id);
    expect(done.body.reply).toBe('Here is the message for the owner.\n\nIt is passed on.');
  });

  it('says a text that was repeated word for word once', async () => {
    const { h, say, read } = await setup();
    h.platform.state.script = () => [
      { text: 'We open at eight.', calls: [SEARCH('hours')] },
      { output: 'We open at eight.' },
    ];
    const sent = await say('when?');
    expect((await read(sent.body.id)).body.reply).toBe('We open at eight.');
  });

  it('counts an answer that is only such chatter as no answer, and does not give its message back', async () => {
    const { h, say, read, decide } = await setup();
    h.platform.state.script = () => [
      {
        text: 'I am sending this to the owner now.',
        calls: [LEAVE({ name: 'Jo', contact: 'jo@x.com', note: 'call me' })],
      },
      { output: '' },
    ];
    const sent = await say('tell the owner');
    const held = await read(sent.body.id);
    await decide(sent.body.id, { callId: held.body.draft.callId, approve: false });
    const done = await read(sent.body.id);
    expect(done.body).toMatchObject({ status: 'failed', error: 'unavailable' });
    const count = h.db.prepare('SELECT SUM(messages) AS n FROM daily').get() as { n: number };
    expect(count.n).toBe(1);
  });
});

describe('what one model call may write', () => {
  it('allows a note in Korean of the longest length', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'hi', turnId: newTurnId() },
    });
    const request = [...h.platform.runs.values()][0]?.request as TAny;
    expect(request.maxOutputTokens).toBe(4_096);
  });
});

describe('the time an agent states', () => {
  it('says that the local time may differ while the owner never chose a zone', () => {
    const base = { name: 'Mina', purpose: 'p', takesMessages: true, titles: [], now: START };
    const guess = instructions({ ...base, timeZone: 'UTC', zoneChosen: false });
    expect(guess).toMatch(/never chose a time zone/u);
    expect(instructions({ ...base, timeZone: 'Europe/Berlin', zoneChosen: true })).not.toMatch(
      /never chose/u,
    );
    // A default that is no guess (Seoul for a Korean agent) gets the plain line.
    expect(instructions({ ...base, timeZone: 'Asia/Seoul', zoneChosen: false })).not.toMatch(
      /never chose/u,
    );
    for (const text of [
      guess,
      instructions({ ...base, timeZone: 'Asia/Seoul', zoneChosen: false }),
    ])
      expect(text).toMatch(
        /for your own use: mention them only when the answer depends on what time it is now/u,
      );
  });

  it('keeps the warning for agents made before the zone was kept, until the owner names one', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    h.db.prepare('UPDATE agents SET zone_chosen = 0').run();
    await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'hi', turnId: newTurnId() },
    });
    const first = [...h.platform.runs.values()][0]?.request as TAny;
    expect(first.instructions).toMatch(/never chose a time zone/u);
    await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { timeZone: 'Europe/Berlin' },
    });
    h.clock.now += 61_000;
    await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'again', turnId: newTurnId() },
      headers: { 'cf-connecting-ip': '198.51.100.9' },
    });
    const second = [...h.platform.runs.values()][1]?.request as TAny;
    expect(second.instructions).not.toMatch(/never chose/u);
  });
});

describe('what the model is told about the person it talks to', () => {
  it('says that the person changed the card themselves and that nothing is to be pointed out', () => {
    const told = sentAnswer(
      { name: '', contact: 'flower_haneul', note: 'n' },
      { name: '', contact: '010-1234-5678', note: 'n' },
    );
    expect(told).toMatch(/person you are talking to corrected/u);
    expect(told).toMatch(/do not point it out/iu);
    expect(told).toMatch(/do not offer to send/iu);
  });

  it('speaks of the person as the one being talked to, in every line that reaches the model', () => {
    const lines = [
      sentAnswer({ name: '', contact: 'c', note: 'n' }, { name: '', contact: 'c', note: 'n' }),
      sentAnswer({ name: '', contact: 'c', note: 'n' }, { name: 'x', contact: 'd', note: 'm' }),
      DECLINED_ANSWER,
      INCOMPLETE_ANSWER,
      buildInput([{ text: 'q', events: [{ kind: 'declined' }] }], 'next'),
    ];
    for (const line of lines) {
      expect(line).not.toMatch(
        /the visitor['\u2019]?s? (choice|chose|edited|approved|note)|The visitor (chose|edited|approved)/u,
      );
    }
    expect(DECLINED_ANSWER).toMatch(/person you are talking to chose not to send/u);
    expect(DECLINED_ANSWER).toMatch(/speak to them as you/iu);
  });

  it('marks an answer that stopped at its length limit, and says to go on right after it', () => {
    const history = [{ text: 'list', reply: 'one two thr', cut: true, events: [] }];
    const input = buildInput(history, 'Please go on.');
    expect(input).toMatch(/stopped at its length limit/u);
    expect(input).toMatch(/right after its last words/u);
    expect(input).toMatch(/without starting over/u);
    const whole = buildInput([{ text: 'list', reply: 'done.', events: [] }], 'more');
    expect(whole).not.toMatch(/length limit/u);
    // Only the latest answer carries the mark.
    const older = buildInput(
      [
        { text: 'a', reply: 'cut off', cut: true, events: [] },
        { text: 'b', reply: 'whole', events: [] },
      ],
      'x',
    );
    expect(older).not.toMatch(/length limit/u);
  });

  it('carries the mark from the store: a cut turn is cut in the history of the next', () => {
    const { sql } = nodeSql();
    const store = createStore(sql);
    sql.run("INSERT INTO users (id, email, created_at, key) VALUES ('u1', 'a@x.com', 1, 'k')");
    store.createAgent(
      'u1',
      {
        id: 'a1',
        slug: 'abcdefghjk',
        name: 'n',
        purpose: 'p',
        greeting: 'g',
        starters: [],
        locale: 'en',
        accent: 'ink',
        takesMessages: true,
        timeZone: 'UTC',
      },
      START,
    );
    const first = store.beginTurn({
      agentId: 'a1',
      newConversationId: 'c1',
      turnId: 't1'.padEnd(22, 'x'),
      text: 'list',
      tryout: false,
      net: 'n',
      now: START,
    });
    if (first.kind !== 'ok') throw new Error('not begun');
    store.completeTurn('t1'.padEnd(22, 'x'), 'one two thr', START, true);
    const second = store.beginTurn({
      agentId: 'a1',
      conversationId: 'c1',
      newConversationId: 'c2',
      turnId: 't2'.padEnd(22, 'x'),
      text: 'go on',
      tryout: false,
      net: 'n',
      now: START + 1,
    });
    if (second.kind !== 'ok') throw new Error('not begun');
    expect(second.history[0]).toMatchObject({ reply: 'one two thr', cut: true });
  });
});

describe('names stay with their tables, and page parts are kept', () => {
  const text = (html: string) => extractHtml(`<body>${html}</body>`).text;
  const td = (value: string) => `<td>${value}</td>`;
  const cell = (value: string) => `<tr>${value}</tr>`;

  it('writes the cells before an inner table above it', () => {
    const out = text(
      `<table>${cell(td('Gangnam') + td(`<table>${cell(td('Weekdays') + td('10-22'))}${cell(td('Sunday') + td('closed'))}</table>`))}${cell(td('Hongdae') + td(`<table>${cell(td('Weekdays') + td('11-24'))}</table>`))}</table>`,
    ).split('\n');
    expect(out).toEqual([
      'Gangnam',
      'Weekdays | 10-22',
      'Sunday | closed',
      'Hongdae',
      'Weekdays | 11-24',
    ]);
  });

  it('keeps header and footer where they stand, everywhere, and drops only the navigation', () => {
    expect(
      text(
        '<main><section><header><h3>Gangnam</h3></header><p>Closed Mondays</p></section></main><nav>Home</nav><footer>Open daily 9-18. 12 Quay Street</footer><p>Last</p>',
      ).split('\n'),
    ).toEqual(['Gangnam', 'Closed Mondays', 'Open daily 9-18. 12 Quay Street', 'Last']);
    expect(
      text(
        '<div class="card"><header><p>Basic</p></header><div>3 people</div><footer>$9 a month</footer></div><div class="card"><header><p>Plus</p></header><div>10 people</div><footer>$19 a month</footer></div>',
      ).split('\n'),
    ).toEqual(['Basic', '3 people', '$9 a month', 'Plus', '10 people', '$19 a month']);
    expect(
      text(
        '<header><nav>Menu</nav><h1>Kiln Street</h1><p>Tue to Sat 10-18</p></header><p>Body</p>',
      ).split('\n'),
    ).toEqual(['Kiln Street', 'Tue to Sat 10-18', 'Body']);
  });

  it('keeps the questions in buttons and the text of an aside', () => {
    expect(
      text(
        '<div><h2><button>Can I bring my dog?</button></h2><div>No, sorry.</div></div><aside>Parking is free for two hours.</aside><form><button>Send</button><select><option>x</option></select></form>',
      ).split('\n'),
    ).toEqual(['Can I bring my dog?', 'No, sorry.', 'Parking is free for two hours.', 'Send']);
  });

  it('keeps a cell, a row or a block that its style crosses out, marked as what it was', () => {
    const out = text(
      `<table><tr><th>Class</th><th>Before</th><th>Now</th></tr><tr><td>Wheel</td><td style="text-decoration:line-through">50,000</td><td>35,000</td></tr></table>`,
    ).split('\n');
    expect(out).toEqual([
      'Class | Before | Now',
      'Class: Wheel | Before: (before: 50,000) | Now: 35,000',
    ]);
    expect(
      text(
        '<table><tr><td>Monday</td><td>18:00</td></tr><tr style="text-decoration: line-through"><td>Tuesday</td><td>19:00</td></tr></table>',
      ).split('\n'),
    ).toEqual(['Monday | 18:00', '(before: Tuesday) | (before: 19:00)']);
    expect(
      text(
        '<div style="text-decoration:line-through"><p>Lunch 12-13</p><p>Closed Saturday</p></div><p>No break from April.</p><del><p>Closed Sunday</p></del>',
      ).split('\n'),
    ).toEqual([
      '(before: Lunch 12-13)',
      '(before: Closed Saturday)',
      'No break from April.',
      '(before: Closed Sunday)',
    ]);
  });

  it('reads a group merged over a long run of rows', () => {
    const rows = Array.from(
      { length: 20 },
      (_, at) =>
        `<tr>${at === 0 ? '<td rowspan="20">Therapy</td>' : ''}<td>Item ${at + 1}</td><td>${at + 1}0</td></tr>`,
    ).join('');
    const out = text(
      `<table><tr><th>Group</th><th>Item</th><th>Price</th></tr>${rows}</table>`,
    ).split('\n');
    // A merged cell stands in every place it covers, so no row moves.
    expect(out[20]).toBe('Therapy | Item 20 | 200');
    expect(out[1]).toBe('Therapy | Item 1 | 10');
  });

  it('keeps the text of a form but not its controls', () => {
    expect(
      text(
        '<form><p>A single class is $32.</p><select><option>One</option></select><button>Go</button><textarea>x</textarea></form>',
      ),
    ).toBe('A single class is $32.\nGo');
  });

  it('writes the words of a picture, and says there is a picture in an empty table cell', () => {
    expect(text('<p>Delivery</p><img src="d.jpg" alt="Extra 4,000 for islands">')).toBe(
      'Delivery\nExtra 4,000 for islands',
    );
    const out = text(
      `<table><tr><th>Time</th><th>Mon</th></tr>${cell(td('am') + td('<img src="o.gif" alt="open">'))}${cell(td('pm') + td('<img src="x.gif">'))}</table>`,
    ).split('\n');
    expect(out).toEqual(['Time | Mon', 'Time: am | Mon: open', 'Time: pm | Mon: (picture)']);
  });

  it('ends a crossing-out that is never closed at the next block', () => {
    expect(text('<p><s>Old price $40</p><p>New price $28</p>')).toBe(
      '(before: Old price $40)\nNew price $28',
    );
    expect(text('<ul><li><strike>Carrot cake $5</li><li>Cheesecake $6</li></ul>')).toBe(
      '- (before: Carrot cake $5)\n- Cheesecake $6',
    );
  });

  it('counts a style that crosses out like <s>', () => {
    expect(text('<p><span style="text-decoration:line-through">50,000</span> 35,000</p>')).toBe(
      '35,000',
    );
    expect(
      text(
        '<p><span style="color:red;text-decoration: line-through">Sunday class</span> is full</p>',
      ),
    ).toBe('(before: Sunday class) is full');
  });

  it('joins a point only before two digits and a comma only before three', () => {
    expect(text('<p><span>1.</span><span>350,000</span></p>')).toBe('1. 350,000');
    expect(text('<p>$9.<sup>99</sup></p>')).toBe('$9.99');
    expect(text('<p>350,<b>000</b></p>')).toBe('350,000');
  });

  it('puts a space between two numbers from two elements', () => {
    expect(text('<p><strong>10</strong><strong>350,000</strong></p>')).toBe('10 350,000');
    expect(text('<p><time>10:00</time><time>18:00</time></p>')).toBe('10:00 18:00');
  });
});

describe('an answer the desk shortens', () => {
  it('is marked as cut, and an answer within the limit is not', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    const ask = async (output: string, ip: string) => {
      h.platform.state.script = () => [{ output }];
      const sent = await h.call('POST', `/api/public/${agent.slug}/messages`, {
        body: { text: 'list', turnId: newTurnId() },
        headers: { 'cf-connecting-ip': ip },
      });
      return (await h.call('GET', `/api/turns/${sent.body.id}`)).body;
    };
    const long = await ask('a'.repeat(25_000), '203.0.113.1');
    expect(long.reply).toHaveLength(MAX_REPLY_CHARS);
    expect(long.cut).toBe(true);
    const fits = await ask('b'.repeat(15_000), '203.0.113.2');
    expect(fits.reply).toHaveLength(15_000);
    expect(fits.cut).toBeFalsy();
  });
});

describe('a page of a million characters costs a bounded amount of work, whatever it is made of', () => {
  const MB = 1_000_000;
  const repeated = (unit: string) => unit.repeat(Math.ceil(MB / unit.length));

  it.each([
    ['crossed-out words', repeated('<s>a</s> b ')],
    ['crossed-out and never closed', repeated('<s>a<p>')],
    ['crossed out by style', repeated('<span style="text-decoration:line-through">a</span>')],
    ['inline elements in one line', repeated('<span>a</span>')],
    ['numbers from two elements', repeated('<b>1</b><b>2</b>')],
    ['rows of one cell', `<table>${repeated('<tr><td>x</td></tr>')}</table>`],
    [
      'tables inside cells',
      repeated('<table><tr><td>a</td><td><table><tr><td>b</td></tr></table></td></tr></table>'),
    ],
    ['footers', repeated('<footer>f</footer>')],
    [
      'one very wide row above many short ones',
      `<table><tr>${'<td colspan=16>'.repeat(1875)}</tr>${'<tr><td>'.repeat(29_000)}</table>`,
    ],
    ['a long style attribute', `<p style="${'text-decoration '.repeat(60_000)}">x`],
    ['many tables in the cells of one row', `<table><tr>${repeated('<td><table></table>')}`],
    ['tables nested without end', repeated('<table><tr><td>a')],
    [
      'rows crossed out by style',
      `<table>${repeated('<tr style="text-decoration:line-through"><td>x</td></tr>')}</table>`,
    ],
    ['blocks inside del', repeated('<del><p>a</p></del>')],
    ['blocks inside del in one cell', `<table><tr><td>${repeated('<del><p>a</p></del>')}</table>`],
    ['buttons and asides', repeated('<button>b</button><aside>a</aside>')],
    ['pictures', repeated('<img alt="a">')],
    ['forms', repeated('<form><p>a</p></form>')],
    ['comments', repeated('<!-- a -->')],
    ['scripts', repeated('<script>a</script>')],
  ])('%s: no more than three times its length', (_name, html) => {
    expect(measured(`<body>${html}</body>`).work).toBeLessThanOrEqual(3 * html.length);
  });

  // A merged cell stands in up to forty thousand places, so only the budget bounds these.
  it.each([
    [
      'over a large grid',
      `<table>${repeated('<tr><td rowspan=16 colspan=16>x</td></tr>')}</table>`,
    ],
    [
      'over two hundred places',
      `<table><tr>${repeated('<td rowspan=200 colspan=200>x</td>')}</tr></table>`,
    ],
    [
      'down from the end of a very wide row',
      `<table><tr>${'<td>'.repeat(249_000)}<td rowspan=200>x${'<tr><td>'.repeat(200)}</table>`,
    ],
    [
      'with a long text in each',
      repeated(
        `<table><tr><td rowspan=200 colspan=200>${'y'.repeat(1_000)}${'<tr><td>'.repeat(199)}</table>`,
      ),
    ],
  ])('cells merged %s: the budget and the step that used it up', (_name, html) => {
    const { text, work } = measured(`<body>${html}</body>`);
    expect(work).toBeGreaterThan(PAGE_WORK);
    expect(work).toBeLessThanOrEqual(PAGE_WORK + html.length);
    expect(text.length).toBeLessThanOrEqual(PAGE_WORK);
  });
});

describe('the store cannot be filled by making and deleting agents', () => {
  it('remembers only an agent that was public, and lets an owner make twenty a day', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    for (let i = 0; i < 20; i += 1) {
      const made = await makeAgent(h, cookie, { name: `Agent ${i}` });
      if (i === 0) await publishAgent(h, cookie, made.id);
      await h.call('DELETE', `/api/agents/${made.id}`, { cookie });
    }
    // Only the one that was public is remembered for reports.
    expect(count(h, 'gone_agents')).toBe(1);
    const next = await h.call('POST', '/api/agents', {
      cookie,
      body: { name: 'One more', purpose: 'p', locale: 'en' },
    });
    expect(next.status).toBe(429);
    expect(next.body.error.code).toBe('agents_daily_limit');
    h.clock.now += DAY;
    const later = await h.call('POST', '/api/agents', {
      cookie,
      body: { name: 'One more', purpose: 'p', locale: 'en' },
    });
    expect(later.status).toBe(201);
  });
});

describe('all the searches of one answer read a bounded amount', () => {
  const entries = [
    {
      id: 'e',
      title: 'Big',
      text: Array.from(
        { length: 200 },
        (_, at) => `Passage ${at} about gardens. ${'word '.repeat(120)}`,
      ).join('\n\n'),
    },
  ];
  const call = (id: string) => ({
    id,
    name: 'search_knowledge',
    arguments: { query: 'gardens passage' },
  });

  it('gives the later searches what is left, then a line that says to answer', () => {
    const first = answerSearch(call('a'), entries, true, false, SEARCH_CHARS_PER_ANSWER);
    expect(first.chars).toBeGreaterThan(5_000);
    let room = SEARCH_CHARS_PER_ANSWER - first.chars;
    const second = answerSearch(call('b'), entries, true, false, room);
    room -= second.chars;
    const third = answerSearch(call('c'), entries, true, false, room);
    room -= third.chars;
    const fourth = answerSearch(call('d'), entries, true, false, room);
    expect(first.chars + second.chars + third.chars + fourth.chars).toBeLessThanOrEqual(
      SEARCH_CHARS_PER_ANSWER,
    );
    expect(fourth.result.output).toBe(ENOUGH_READ);
    expect(fourth.chars).toBe(0);
  });

  it('holds over the searches a model makes in one turn', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { title: 'Big', text: entries[0]?.text.slice(0, 55_000) },
    });
    const search = (query: string) => ({ name: 'search_knowledge', arguments: { query } });
    h.platform.state.script = () => [
      { calls: [search('gardens passage'), search('gardens word')] },
      { calls: [search('passage about gardens'), search('gardens')] },
      { output: 'done' },
    ];
    const sent = await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'tell me', turnId: newTurnId() },
    });
    await h.call('GET', `/api/turns/${sent.body.id}`);
    await h.call('GET', `/api/turns/${sent.body.id}`);
    const run = h.platform.runs.get(sent.body.id);
    const total = (run?.answered ?? [])
      .flatMap((entry) => entry.toolResults)
      .reduce((sum, result) => sum + (result.output?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(SEARCH_CHARS_PER_ANSWER + 4 * ENOUGH_READ.length);
    expect(run?.answered).toHaveLength(2);
  });
});

describe('searches asked for at once', () => {
  it('share the room that is left evenly, and what one does not use goes to the others', async () => {
    const h = harness();
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    const big = Array.from(
      { length: 70 },
      (_, at) =>
        `Garden passage ${at} about ${at < 35 ? 'roses' : 'tulips'}. ${'word '.repeat(120)}`,
    ).join('\n\n');
    await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { title: 'Garden', text: big },
    });
    const search = (query: string) => ({ name: 'search_knowledge', arguments: { query } });
    h.platform.state.script = () => [
      { calls: [search('roses'), search('roses garden'), search('garden roses')] },
      { output: 'done' },
    ];
    const sent = await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'tell me', turnId: newTurnId() },
    });
    await h.call('GET', `/api/turns/${sent.body.id}`);
    const sizes = (h.platform.runs.get(sent.body.id)?.answered[0]?.toolResults ?? []).map(
      (result) => result.output?.length ?? 0,
    );
    expect(sizes).toHaveLength(3);
    // Each got about a third of the 24,000, none everything and none nothing.
    for (const size of sizes) {
      expect(size).toBeGreaterThan(6_000);
      expect(size).toBeLessThanOrEqual(SEARCH_CHARS_PER_ANSWER / 3 + ENOUGH_READ.length + 10);
    }
  });
});

describe('the units a network and an owner may use of the service’s day', () => {
  async function setup(dailyUnits: number) {
    const h = harness({ dailyUnits });
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    const say = async (ip: string) => {
      const sent = await h.call('POST', `/api/public/${agent.slug}/messages`, {
        body: { text: 'hello', turnId: newTurnId() },
        headers: { 'cf-connecting-ip': ip },
      });
      if (sent.status === 202) await h.call('GET', `/api/turns/${sent.body.id}`);
      return sent;
    };
    return { h, cookie, agent, say };
  }

  it('refuses a network that used its share of the day, and only that network', async () => {
    const { h, say } = await setup(40_000);
    h.platform.state.script = () => [{ output: 'ok', units: 5_000 }];
    expect((await say('203.0.113.1')).status).toBe(202);
    expect((await say('203.0.113.1')).status).toBe(202);
    const refused = await say('203.0.113.1');
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('visitor_daily_limit');
    expect((await say('203.0.113.2')).status).toBe(202);
  });

  it('refuses the agents of one owner together at their share of the day', async () => {
    const { h, say } = await setup(40_000);
    h.platform.state.script = () => [{ output: 'ok', units: 5_000 }];
    for (let i = 0; i < 3; i += 1) expect((await say(`203.0.113.${i + 10}`)).status).toBe(202);
    expect((await say('203.0.113.20')).status).toBe(202);
    const refused = await say('203.0.113.99');
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('agent_daily_limit');
  });

  it('counts a turn that failed by what the platform reported, and a lost one by what it held back', async () => {
    const { h, say, agent } = await setup(1_000_000);
    h.platform.state.script = () => [
      { fail: 'failed', reason: 'agent.run/model-server-error', units: 700 },
    ];
    await say('203.0.113.1');
    const used = () =>
      (
        h.db.prepare("SELECT SUM(units) AS n FROM unit_days WHERE key LIKE 'n:%'").get() as {
          n: number;
        }
      ).n;
    expect(used()).toBe(700);
    // A turn whose run was lost.
    h.platform.state.script = () => [{ output: 'x' }];
    const lost = await h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text: 'hi', turnId: newTurnId() },
      headers: { 'cf-connecting-ip': '203.0.113.5' },
    });
    h.platform.runs.delete(lost.body.id);
    h.clock.now += STALE_TURN_MS + 1;
    await h.call('GET', `/api/turns/${lost.body.id}`);
    // A run that was lost keeps what the turn held back when it began.
    expect(used()).toBeGreaterThan(700);
    expect(used()).toBeLessThanOrEqual(700 + RESERVE_CAP_UNITS);
  });

  it('is counted once however often the turn is read', async () => {
    const { h, say } = await setup(1_000_000);
    h.platform.state.script = () => [{ output: 'ok', units: 321 }];
    const sent = await say('203.0.113.1');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    await h.call('GET', `/api/turns/${sent.body.id}`);
    const used = h.db
      .prepare("SELECT SUM(units) AS n FROM unit_days WHERE key LIKE 'n:%'")
      .get() as { n: number };
    expect(used.n).toBe(321);
  });
});

describe('names without their spaces', () => {
  it.each([
    'RobotaDesk',
    'RobotaFrontDesk',
    'Robota\u2122',
    'Robota\u00AE Support',
    'RobotaSupport',
    'OfficialRobota',
    'DeskGuide',
    'FrontDeskGuide',
    '\uB85C\uBCF4\uD0C0\uD504\uB7F0\uD2B8\uB370\uC2A4\uD06C',
    '\uB85C\uBCF4\uD0C0\uD504\uB860\uD2B8\uB370\uC2A4\uD06C',
    '\uB85C\uBCF4\uD0C0\uB370\uC2A4\uD06C',
    '\uB85C\uBCF4\uD0C0\uACE0\uAC1D\uC13C\uD130',
    '\uB370\uC2A4\uD06C\uC548\uB0B4',
    '\uACF5\uC2DD\uB85C\uBCF4\uD0C0',
  ])('refuses %s', (name) => expect(isReservedName(name)).toBe(true));

  it.each([
    'Robot Academy',
    'Robotaxi Tours',
    '\uB85C\uBCF4\uD0C0\uC6B4',
    'Support Group',
    'Desk Lamps',
    'Front Desk',
  ])('lets %s through', (name) => expect(isReservedName(name)).toBe(false));
});

describe('a hold on an owner who has not signed in since digests were kept', () => {
  it('gives the owner their digest and outlives the account', () => {
    const { sql, db } = nodeSql();
    const store = createStore(sql);
    db.exec("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@x.com', 1)");
    expect(store.setOwnerSuspended('u1', true, START, 'digest-a')).toBe(true);
    expect((db.prepare("SELECT key FROM users WHERE id = 'u1'").get() as TAny).key).toBe(
      'digest-a',
    );
    store.deleteAccount('u1', START, 'digest-a');
    store.issueCode('a@x.com', 'net', 'req', 'hash', START, 'digest-a');
    const opened = store.redeemCode('a@x.com', 'req', 'hash', 's1', 'u2', START, 'digest-a');
    expect(opened.kind).toBe('ok');
    expect(
      (db.prepare("SELECT suspended FROM users WHERE email = 'a@x.com'").get() as TAny).suspended,
    ).toBe(1);
  });
});

describe('what is given back, and what a try-out may use', () => {
  function seed() {
    const { sql, db } = nodeSql();
    const store = createStore(sql);
    for (const owner of ['u1', 'u2']) {
      db.exec(
        `INSERT INTO users (id, email, created_at, key) VALUES ('${owner}', '${owner}@x.com', 1, 'k-${owner}')`,
      );
      for (const n of [1, 2])
        store.createAgent(
          owner,
          {
            id: `${owner}a${n}`,
            slug: `abcdefg${owner}${n}`,
            name: 'n',
            purpose: 'p',
            greeting: 'g',
            starters: [],
            locale: 'en',
            accent: 'ink',
            takesMessages: true,
            timeZone: 'UTC',
          },
          START,
        );
    }
    return { store, db };
  }
  const AGENTS = ['u1a1', 'u1a2', 'u2a1', 'u2a2'];
  const begin = (store: ReturnType<typeof seed>['store'], i: number, tryout: boolean) =>
    store.beginTurn({
      agentId: AGENTS[i % AGENTS.length] ?? 'u1a1',
      newConversationId: `c${i}`,
      turnId: `t${i}`.padEnd(22, 'x'),
      text: 'x',
      tryout,
      net: 'one-network',
      now: START,
    });

  it('gives back at most five a day to a network, a try-out included', () => {
    const { store, db } = seed();
    for (let i = 0; i < 32; i += 4) {
      expect(begin(store, i, true).kind).toBe('ok');
      store.failTurn(`t${i}`.padEnd(22, 'x'), 'unavailable', START, true);
    }
    const left = (db.prepare('SELECT SUM(messages) AS n FROM daily').get() as TAny).n;
    expect(left).toBe(3);
  });

  it('answers a daily refusal when a network has tried out too much', () => {
    const { store } = seed();
    for (let i = 0; i < TRYOUTS_PER_NETWORK_DAY; i += 1)
      expect(begin(store, i, true).kind).toBe('ok');
    expect(begin(store, 999, true).kind).toBe('visitor_daily_limit');
  });
});

describe('with sign-up closed', () => {
  it('answers alike for every address when the allowance of mail is spent', async () => {
    const h = harness({
      signUp: false,
      limiters: { mail: { limit: async () => ({ success: false }) } },
    });
    h.db.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'owner@x.com', 1)").run();
    const ask = (email: string) =>
      h.call('POST', '/api/session/code', { body: { email, locale: 'en' } });
    const known = await ask('owner@x.com');
    const unknown = await ask('stranger@x.com');
    expect(known.status).toBe(unknown.status);
    expect(Object.keys(known.body)).toEqual(Object.keys(unknown.body));
  });
});

describe('units are counted when they are spent, not when somebody reads the end', () => {
  async function setup(dailyUnits = 1_200_000) {
    const h = harness({ dailyUnits });
    const cookie = await h.signIn('owner@x.com');
    const agent = await makeAgent(h, cookie, { name: 'Mina' });
    await publishAgent(h, cookie, agent.id);
    await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { title: 'Hours', text: 'We open at eight. '.repeat(100) },
    });
    const say = (ip: string, conversationId?: string) =>
      h.call('POST', `/api/public/${agent.slug}/messages`, {
        body: {
          text: 'When do you open?',
          turnId: newTurnId(),
          ...(conversationId ? { conversationId } : {}),
        },
        headers: { 'cf-connecting-ip': ip },
      });
    const counted = (prefix = 'n:') =>
      (
        h.db
          .prepare('SELECT COALESCE(SUM(units), 0) AS n FROM unit_days WHERE key LIKE ?')
          .get(`${prefix}%`) as { n: number }
      ).n;
    return { h, cookie, agent, say, counted };
  }

  const search = (query: string) => ({ name: 'search_knowledge', arguments: { query } });
  /** A knowledge too large to be read whole, so a second search is not told it was all read already. */
  async function withGarden(dailyUnits = 60_000) {
    const made = await setup(dailyUnits);
    await made.h.call('POST', `/api/agents/${made.agent.id}/knowledge`, {
      cookie: made.cookie,
      body: {
        title: 'Garden',
        text: Array.from(
          { length: 70 },
          (_, at) => `Garden passage ${at} about roses. ${'word '.repeat(120)}`,
        ).join('\n\n'),
      },
    });
    const useUp = (whose: 'n' | 'o', units = 100_000) =>
      made.h.db.prepare('UPDATE unit_days SET units = ? WHERE key LIKE ?').run(units, `${whose}:%`);
    return { ...made, useUp };
  }

  it('holds back an estimate when a turn begins, so turns begun together cannot all pass', async () => {
    const { h, say, counted } = await setup(40_000);
    h.platform.state.script = () => [{ pause: true }, { output: 'ok', units: 60_000 }];
    const all = [];
    for (let i = 0; i < 12; i += 1) all.push(await say(`203.0.113.${i + 1}`));
    const admitted = all.filter((answer) => answer.status === 202).length;
    expect(admitted).toBeGreaterThanOrEqual(1);
    // Each begins from a network of its own; the owner's share of the day stops them together.
    expect(admitted).toBeLessThan(12);
    expect(counted('o:')).toBeLessThanOrEqual(40_000 * 0.4 + RESERVE_CAP_UNITS);
    const refused = all.find((answer) => answer.status !== 202);
    expect(refused?.body.error.code).toBe('agent_daily_limit');
  });

  it('lets a class of twenty behind one address all ask at once, with no turn limit in their way', async () => {
    const { h, say } = await setup();
    h.platform.state.script = () => [{ pause: true }, { output: 'ok', units: 2_000 }];
    const answers = [];
    for (let i = 0; i < 20; i += 1) answers.push(await say('203.0.113.5'));
    expect(answers.filter((answer) => answer.status === 202)).toHaveLength(20);
    for (const answer of answers) h.platform.resume(answer.body.id);
    for (const answer of answers) await h.call('GET', `/api/turns/${answer.body.id}`);
    expect((await say('203.0.113.5')).status).toBe(202);
  });

  it('hands every admitted turn the passages of its first search, past the share or not', async () => {
    for (const knowledge of [
      'We open at eight. '.repeat(100),
      '\uAC00\uACA9\uACFC \uC601\uC5C5 \uC2DC\uAC04\uC744 \uC548\uB0B4\uD569\uB2C8\uB2E4 '.repeat(
        750,
      ),
    ]) {
      const { h, cookie, agent, say } = await setup();
      await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
        cookie,
        body: { title: 'Long', text: knowledge.slice(0, 11_000) },
      });
      const search = (query: string) => ({ name: 'search_knowledge', arguments: { query } });
      h.platform.state.script = () => [{ calls: [search('hours')] }, { output: 'ok', units: 1 }];
      // Half of the network's share was used before, and twenty ask at once from the same address.
      const before = await say('203.0.113.5');
      await h.call('GET', `/api/turns/${before.body.id}`);
      const used = h.db.prepare("UPDATE unit_days SET units = ? WHERE key LIKE 'n:%'");
      expect(used.run((1_200_000 * 0.15) / 2).changes).toBe(1);
      const answers = [];
      for (let i = 0; i < 20; i += 1) answers.push(await say('203.0.113.5'));
      const admitted = answers.filter((answer) => answer.status === 202);
      // What they hold back together fills the share before the first of them has searched.
      expect(admitted.length).toBeGreaterThan(5);
      expect(admitted.length).toBeLessThan(20);
      for (const answer of admitted) await h.call('GET', `/api/turns/${answer.body.id}`);
      for (const answer of admitted) {
        const given = h.platform.runs.get(answer.body.id)?.answered[0]?.toolResults[0]?.output;
        expect(given).not.toBe(ENOUGH_READ);
        expect(given?.length ?? 0).toBeGreaterThan(100);
      }
    }
  });

  it('hands the line that enough was read, and records no source, for a second search past the share', async () => {
    const { h, say } = await withGarden();
    h.platform.state.script = () => [
      { calls: [search('roses')] },
      { calls: [search('garden roses')] },
      { output: 'ok', units: 1 },
    ];
    const first = await say('203.0.113.5');
    await h.call('GET', `/api/turns/${first.body.id}`);
    // The network has used its share meanwhile (another turn of it was read to a large end).
    h.db.prepare("UPDATE unit_days SET units = 100000 WHERE key LIKE 'n:%'").run();
    const read = await h.call('GET', `/api/turns/${first.body.id}`);
    const answered = h.platform.runs.get(first.body.id)?.answered ?? [];
    expect(answered[0]?.toolResults[0]?.output).not.toBe(ENOUGH_READ);
    expect(answered[1]?.toolResults[0]?.output).toBe(ENOUGH_READ);
    // The first search is shown with its source; the second, which read nothing, with none.
    expect(read.body.steps).toEqual([
      { kind: 'search', query: 'roses', titles: ['Garden'] },
      { kind: 'search', query: 'garden roses', titles: [] },
    ]);
  });

  it.each([
    ['n', 'visitor_daily_limit'],
    ['o', 'agent_daily_limit'],
  ] as const)(
    'stops an agent that goes on searching past a share (%s) after it was told to answer',
    async (whose, code) => {
      const { h, say, useUp } = await withGarden();
      h.platform.state.script = () => [
        { calls: [search('roses')] },
        { calls: [search('garden')] },
        { calls: [search('garden roses')] },
        { calls: [search('passage')] },
        { output: 'ok', units: 1 },
      ];
      const sent = await say('203.0.113.5');
      await h.call('GET', `/api/turns/${sent.body.id}`);
      useUp(whose);
      let read = await h.call('GET', `/api/turns/${sent.body.id}`);
      for (let i = 0; i < 4; i += 1) read = await h.call('GET', `/api/turns/${sent.body.id}`);
      expect(read.body).toMatchObject({ status: 'failed', error: code });
      // The first search and the line that enough was read, then no further call of the model.
      const answered = h.platform.runs.get(sent.body.id)?.answered ?? [];
      expect(answered).toHaveLength(2);
      expect(answered[1]?.toolResults[0]?.output).toBe(ENOUGH_READ);
    },
  );

  it('gives a first search past the share the room of one search, however many are asked at once', async () => {
    const { h, say, useUp } = await withGarden();
    const read = async (queries: string[]) => {
      h.platform.state.script = () => [
        { pause: true },
        { calls: queries.map(search) },
        { output: 'ok', units: 1 },
      ];
      h.db.prepare("UPDATE unit_days SET units = 0 WHERE key LIKE 'n:%'").run();
      const sent = await say('203.0.113.5');
      useUp('n', 10_000);
      h.platform.resume(sent.body.id);
      for (let i = 0; i < 3; i += 1) await h.call('GET', `/api/turns/${sent.body.id}`);
      return (h.platform.runs.get(sent.body.id)?.answered[0]?.toolResults ?? []).map(
        (result) => result.output ?? '',
      );
    };
    const one = await read(['roses']);
    // As much as a search ever returns, and not cut.
    expect(one[0]?.length).toBeGreaterThan(9_000);
    expect(one[0]).not.toContain(ENOUGH_READ);
    const three = await read(['roses', 'garden', 'passage']);
    expect(three).toHaveLength(3);
    expect(three.join('').length).toBeLessThanOrEqual(12_000 + 3 * (ENOUGH_READ.length + 2));
  });

  it.each([
    ['n', 'visitor_daily_limit'],
    ['o', 'agent_daily_limit'],
  ] as const)(
    'stops a turn that has read nothing far past a share (%s), and gives its message back',
    async (whose, code) => {
      const { h, say, useUp } = await withGarden();
      h.platform.state.script = () => [
        { pause: true },
        { calls: [search('roses')] },
        { output: 'ok', units: 1 },
      ];
      const asked = () =>
        h.db
          .prepare(
            'SELECT (SELECT SUM(messages) FROM net_daily) AS net, (SELECT SUM(messages) FROM owner_daily) AS owner',
          )
          .get();
      const sent = await say('203.0.113.5');
      expect(asked()).toEqual({ net: 1, owner: 1 });
      useUp(whose);
      h.platform.resume(sent.body.id);
      const read = await h.call('GET', `/api/turns/${sent.body.id}`);
      expect(read.body).toMatchObject({ status: 'failed', error: code, steps: [] });
      expect(h.platform.runs.get(sent.body.id)?.answered).toHaveLength(0);
      expect(asked()).toEqual({ net: 0, owner: 0 });
    },
  );

  it.each([
    ['one after another', false],
    ['at the same moment', true],
  ])(
    'holds turns that were let in together near the share when they are read %s',
    async (_, atOnce) => {
      const day = 600_000;
      const { h, cookie, agent, say, counted } = await setup(day);
      // Hangul, where a search hands over about four times as many tokens as in English.
      for (const title of ['One', 'Two', 'Three'])
        await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
          cookie,
          body: { title, text: '\uAC00\uACA9 \uC548\uB0B4 '.repeat(1_800) },
        });
      h.platform.state.script = () => [
        { pause: true },
        { calls: [search('\uAC00\uACA9'), search('\uC548\uB0B4')] },
        { pause: true },
      ];
      const begun: string[] = [];
      for (
        let answer = await say('203.0.113.5');
        answer.status === 202;
        answer = await say('203.0.113.5')
      )
        begun.push(answer.body.id);
      for (const id of begun) h.platform.resume(id);
      const look = async (id: string) => (await h.call('GET', `/api/turns/${id}`)).body.status;
      const read: string[] = [];
      if (atOnce) read.push(...(await Promise.all(begun.map(look))));
      else for (const id of begun) read.push(await look(id));
      expect(read).toContain('working');
      expect(read).toContain('failed');
      // The share, the part it may be passed by, and the one turn that crossed the line.
      expect(counted()).toBeLessThan(day * (0.15 + 0.15) + 30_000);
    },
  );

  it('never ends a turn past the share in place of a card for the visitor', async () => {
    const { h, say, useUp } = await withGarden();
    const leave = { name: 'leave_message', arguments: { contact: 'c@x.com', note: 'n' } };
    h.platform.state.script = () => [
      { calls: [search('roses')] },
      { calls: [search('garden')] },
      { calls: [leave] },
      { output: 'Sent.', units: 1 },
    ];
    const sent = await say('203.0.113.5');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    useUp('n');
    let read = await h.call('GET', `/api/turns/${sent.body.id}`);
    for (let i = 0; i < 2 && read.body.status === 'working'; i += 1)
      read = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(read.body.status).toBe('confirm');
    await h.call('POST', `/api/turns/${sent.body.id}/decision`, {
      body: { approve: true, callId: read.body.draft.callId },
    });
    read = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(read.body).toMatchObject({ status: 'done', reply: 'Sent.' });
  });

  it('carries out what the visitor decided past the share, and stops an agent that asks for more', async () => {
    const { h, say, useUp } = await withGarden();
    const leave = (note: string) => ({
      name: 'leave_message',
      arguments: { contact: 'c@x.com', note },
    });
    h.platform.state.script = () => [
      { calls: [search('roses')] },
      { calls: [leave('first')] },
      { calls: [leave('second')] },
      { output: 'ok', units: 1 },
    ];
    const sent = await say('203.0.113.5');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    useUp('n');
    const card = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(card.body.status).toBe('confirm');
    await h.call('POST', `/api/turns/${sent.body.id}/decision`, {
      body: { approve: true, callId: card.body.draft.callId },
    });
    const read = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(read.body).toMatchObject({ status: 'failed', error: 'visitor_daily_limit' });
    // The visitor still sees that the message went out, and it went out once.
    expect(read.body.steps.at(-1)).toMatchObject({ kind: 'message', sent: true });
    expect(h.db.prepare('SELECT note FROM left_messages').all()).toEqual([{ note: 'first' }]);
    expect(h.platform.runs.get(sent.body.id)?.answered).toHaveLength(2);
  });

  it('leaves a turn alone that shows its card by the time a slow reader wants to stop it', async () => {
    const { h, say } = await withGarden();
    const leave = { name: 'leave_message', arguments: { contact: 'c@x.com', note: 'n' } };
    h.platform.state.script = () => [{ calls: [leave] }, { output: 'ok', units: 1 }];
    const sent = await say('203.0.113.5');
    expect((await h.call('GET', `/api/turns/${sent.body.id}`)).body.status).toBe('confirm');
    const stop = () =>
      h.store.failTurn(sent.body.id, 'visitor_daily_limit', h.clock.now, false, true);
    expect(await stop()).toBe(false);
    expect((await h.call('GET', `/api/turns/${sent.body.id}`)).body.status).toBe('confirm');
  });

  it('hands over and records no passages with a card that is decided far past the share', async () => {
    const { h, say, useUp } = await withGarden();
    const leave = { name: 'leave_message', arguments: { contact: 'c@x.com', note: 'n' } };
    h.platform.state.script = () => [
      { calls: [search('roses'), leave] },
      { output: 'Sent.', units: 1 },
    ];
    const sent = await say('203.0.113.5');
    const card = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(card.body).toMatchObject({ status: 'confirm', steps: [{ titles: ['Garden'] }] });
    useUp('n');
    await h.call('POST', `/api/turns/${sent.body.id}/decision`, {
      body: { approve: true, callId: card.body.draft.callId },
    });
    const read = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(read.body).toMatchObject({ status: 'done', reply: 'Sent.' });
    expect(read.body.steps).toEqual([
      { kind: 'search', query: 'roses', titles: [] },
      { kind: 'message', sent: true },
    ]);
    const results = h.platform.runs.get(sent.body.id)?.answered[0]?.toolResults ?? [];
    expect(results.map((result) => result.output)).toContain(ENOUGH_READ);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM left_messages').get()).toEqual({ n: 1 });
  });

  it('tells a turn that has read something to answer, when the far end is passed as it reads on', async () => {
    const { h, say, useUp } = await withGarden();
    h.platform.state.script = () => [{ calls: [search('roses')] }, { pause: true }];
    const sent = await say('203.0.113.5');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    const decide = (action: string, searched: boolean) =>
      h.store.decideReading(sent.body.id, action, 60_000, searched, h.clock.now);
    const hand = (action: string, searched: boolean) =>
      h.store.handOver(sent.body.id, 10, action, h.clock.now, { dailyUnits: 60_000, searched });
    h.db.prepare('UPDATE unit_days SET units = 0').run();
    expect(await decide('late', true)).toBe('all');
    useUp('n');
    expect(await hand('late', true)).toBe(false);
    expect(await decide('late', true)).toBe('nothing');
    // One that has read nothing is stopped instead.
    expect(await hand('first', false)).toBe(false);
    expect(await decide('first', false)).toBe('visitor_daily_limit');
  });

  it('keeps what was decided with the action: a card beside a search, and a retry, hand over alike', async () => {
    const { h, say } = await withGarden();
    const leave = { name: 'leave_message', arguments: { contact: 'c@x.com', note: 'n' } };
    h.platform.state.script = () => [
      { calls: [search('roses')] },
      { calls: [search('garden roses'), leave] },
      { output: 'ok', units: 1 },
    ];
    const sent = await say('203.0.113.5');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    // The share is used up while the card waits for the visitor: the second action was decided before.
    const card = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(card.body.status).toBe('confirm');
    h.db.prepare("UPDATE unit_days SET units = 10000 WHERE key LIKE 'n:%'").run();
    // Decided before the card was shown: with the share still free, the search is handed over.
    await h.call('POST', `/api/turns/${sent.body.id}/decision`, {
      body: { approve: true, callId: card.body.draft.callId },
    });
    const answered = h.platform.runs.get(sent.body.id)?.answered ?? [];
    expect(
      answered[1]?.toolResults.find(
        (result) => result.output !== undefined && result.output.length > 100,
      ),
    ).toBeDefined();
    const stored = JSON.parse((h.db.prepare('SELECT steps FROM turns').get() as TAny).steps);
    expect(stored[1].step).toEqual({ kind: 'search', query: 'garden roses', titles: ['Garden'] });
  });

  it('answers a retry after the platform did not answer as the first time', async () => {
    const { h, say } = await withGarden();
    h.platform.state.script = () => [
      { calls: [search('roses')] },
      { calls: [search('garden roses')] },
      { output: 'ok', units: 1 },
    ];
    const sent = await say('203.0.113.5');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    h.platform.state.failAnswers = 3;
    await h.call('GET', `/api/turns/${sent.body.id}`);
    // The second search is decided now with the share free; then the share is used up and the retry follows.
    h.db.prepare("UPDATE unit_days SET units = 100000 WHERE key LIKE 'n:%'").run();
    h.platform.state.failAnswers = 0;
    await h.call('GET', `/api/turns/${sent.body.id}`);
    const answered = h.platform.runs.get(sent.body.id)?.answered ?? [];
    expect(answered[1]?.toolResults[0]?.output).not.toBe(ENOUGH_READ);
  });

  it('counts a turn nobody reads, and keeps it when the conversation is deleted', async () => {
    const { h, cookie, agent, say, counted } = await setup();
    h.platform.state.script = () => [{ pause: true }];
    const sent = await say('203.0.113.5');
    const held = counted();
    expect(held).toBeGreaterThan(500);
    expect(held).toBeLessThanOrEqual(RESERVE_CAP_UNITS);
    await h.call('DELETE', `/api/agents/${agent.id}/conversations/${sent.body.conversationId}`, {
      cookie,
    });
    expect(counted()).toBe(held);
  });

  it('counts the searches as they are handed over', async () => {
    const { h, say, counted } = await setup();
    const search = (query: string) => ({ name: 'search_knowledge', arguments: { query } });
    h.platform.state.script = () => [
      { calls: [search('hours')] },
      { calls: [search('open')] },
      { pause: true },
    ];
    const sent = await say('203.0.113.5');
    const begun = counted();
    await h.call('GET', `/api/turns/${sent.body.id}`);
    await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(counted()).toBeGreaterThan(begun + 500);
  });

  it('replaces the sum by what the platform reports at the end, also downwards', async () => {
    const { h, say, counted } = await setup();
    h.platform.state.script = () => [{ output: 'ok', units: 120 }];
    const sent = await say('203.0.113.5');
    expect(counted()).toBeGreaterThan(500);
    await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(counted()).toBe(120);
  });

  it('settles the turns nobody reads when the next request wakes the service', async () => {
    const { h, say, counted } = await setup();
    h.platform.state.script = () => [{ output: 'ok', units: 777 }];
    const sent = await say('203.0.113.5');
    expect(counted()).toBeGreaterThan(500);
    h.clock.now += 5 * 60_000;
    await h.call('GET', '/api/session');
    await Promise.all(h.background);
    expect(counted()).toBe(777);
    expect((await h.call('GET', `/api/turns/${sent.body.id}`)).body.status).toBe('done');
  });

  it('counts a share of one network at fifteen of a hundred and of one owner at forty', () => {
    expect(NETWORK_UNIT_SHARE).toBe(0.15);
    expect(OWNER_UNIT_SHARE).toBe(0.4);
  });

  it('lets an owner at one network try an agent as often as it may answer', () => {
    expect(TRYOUTS_PER_NETWORK_DAY).toBeGreaterThanOrEqual(LIMITS.agentMessagesPerDay);
  });

  it('has room in the share of an owner for all the answers the pages promise', () => {
    const config = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8');
    // The first is production's. An answer that looks something up takes about 5,000 units.
    const dailyUnits = Number(/"DAILY_UNITS": "(\d+)"/u.exec(config)?.[1]);
    expect(dailyUnits * OWNER_UNIT_SHARE).toBeGreaterThanOrEqual(
      LIMITS.ownerMessagesPerDay * 5_000,
    );
  });
});

describe('a page is read within a bounded amount of work', () => {
  it('stops with the entry marked as cut when the work is used up', () => {
    const page = `<table>${'<tr><td rowspan=200 colspan=200>x</td></tr>'.repeat(40_000)}</table>`;
    const read = extractHtml(`<body>${page}</body>`, 60_000);
    expect(read.truncated).toBe(true);
  });

  it('leaves an ordinary page whole', () => {
    const page = `<h1>Prices</h1><table><tr><th>Class</th><th>Price</th></tr>${'<tr><td>Wheel</td><td>35,000</td></tr>'.repeat(30)}</table>${'<p>Closed on Mondays.</p>'.repeat(400)}`;
    const read = extractHtml(page, 60_000);
    expect(read.truncated).toBeUndefined();
    expect(read.text.split('\n')).toHaveLength(1 + 31 + 400);
  });
});

describe('what a page loses without saying so', () => {
  const text = (html: string) => extractHtml(`<body>${html}</body>`);

  it('crosses out both lines of a crossing-out over a line break', () => {
    expect(text('<p><s>Weekdays 10:00-20:00<br>Closed on Sunday</s></p>').text).toBe(
      '(before: Weekdays 10:00-20:00 Closed on Sunday)',
    );
  });

  it('keeps the rest of the page after a stray quote in a tag', () => {
    expect(text('<p><img alt="12" pizza"> after</p><p>Next</p>').text).toBe('12 after\nNext');
    expect(text("<p><img alt='Kid's plate'>Plate</p><p>Next</p>").text).toBe('Kid Plate\nNext');
  });

  it('says that a tag which never ends cut the page', () => {
    const read = text('<p>Before</p><p class="x');
    expect(read.text).toBe('Before');
    expect(read.truncated).toBe(true);
  });

  it('reads a `<` before a number or a space as text', () => {
    expect(text('<p>Children <10 years: free. Adults 5 < 6 pay.</p><p>Next</p>').text).toBe(
      'Children <10 years: free. Adults 5 < 6 pay.\nNext',
    );
  });

  it('marks an entry cut when the page went over the byte limit', async () => {
    const body = `<html><body><p>${'word '.repeat(300_000)}</p><p>The end.</p></body></html>`;
    const got = await importPage(
      'https://shop.example.com/long',
      async () => new Response(body, { headers: { 'content-type': 'text/html' } }),
      'agent',
    );
    expect(got.cut).toBe(true);
    const short = await importPage(
      'https://shop.example.com/short',
      async () =>
        new Response(`<p>${'word '.repeat(40)}</p>`, { headers: { 'content-type': 'text/html' } }),
      'agent',
    );
    expect(short.cut).toBe(false);
  });
});

describe('what the store keeps and settles, as the Worker builds it', () => {
  function seed() {
    const { sql, db } = nodeSql();
    const store = createStore(sql);
    db.exec("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@x.com', 1)");
    store.createAgent(
      'u1',
      {
        id: 'a1',
        slug: 'abcdefghjk',
        name: 'n',
        purpose: 'p',
        greeting: 'g',
        starters: [],
        locale: 'en',
        accent: 'ink',
        takesMessages: true,
        timeZone: 'UTC',
      },
      START,
    );
    return { store, db };
  }
  const id = (i: number) => `t${i}`.padEnd(22, 'x');
  const begin = (store: ReturnType<typeof seed>['store'], i: number, net = 'net-a') =>
    store.beginTurn({
      agentId: 'a1',
      newConversationId: `c${i}`,
      turnId: id(i),
      text: 'x',
      tryout: false,
      net,
      dailyUnits: 1e12,
      now: START,
    });

  it('lets one round of settling run in a minute, however many requests overlap', () => {
    const { store } = seed();
    expect(store.claimSettle(START, 60_000)).toBe(true);
    expect(store.claimSettle(START + 1, 60_000)).toBe(false);
    expect(store.claimSettle(START + 59_000, 60_000)).toBe(false);
    expect(store.claimSettle(START + 60_000, 60_000)).toBe(true);
  });

  it('adds the results of one action once, however many readers hand them over', () => {
    const { store, db } = seed();
    begin(store, 1);
    const units = () => (db.prepare('SELECT units FROM turns').get() as TAny).units;
    store.handOver(id(1), 1_000, 'act_1', START);
    const once = units();
    store.handOver(id(1), 1_000, 'act_1', START);
    expect(units()).toBe(once);
    store.handOver(id(1), 1_000, 'act_2', START);
    expect(units()).toBeGreaterThan(once);
  });

  it('leaves out turns that wait for a card still valid, and takes the others in turn', () => {
    const { store, db } = seed();
    for (let i = 0; i < 6; i += 1) {
      begin(store, i, `net-${i}`);
      store.markSubmitted(id(i));
    }
    // Three wait for a card that is still valid, three are plain open turns.
    for (let i = 0; i < 3; i += 1)
      store.setConfirm(id(i), { callId: 'c', name: '', contact: 'x', note: 'n' }, [], START);
    const later = START + 5 * 60_000;
    const first = store.openTurns(later, 120_000, 2);
    const second = store.openTurns(later, 120_000, 2);
    const third = store.openTurns(later, 120_000, 2);
    expect([...first, ...second]).not.toContain(id(0));
    expect(new Set([...first, ...second]).size).toBe(3);
    expect(third).toHaveLength(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM turns').get()).toEqual({ n: 6 });
  });

  it('gives back what cost nothing always, and a failure after a model call five a day', () => {
    const { store, db } = seed();
    const left = () => (db.prepare('SELECT SUM(messages) AS n FROM daily').get() as TAny).n;
    for (let i = 0; i < 8; i += 1) {
      begin(store, i);
      store.failTurn(id(i), 'paused', START, 'always');
    }
    expect(left()).toBe(0);
    for (let i = 10; i < 18; i += 1) {
      begin(store, i);
      store.failTurn(id(i), 'unavailable', START, true);
    }
    expect(left()).toBe(3);
  });

  it('lets no network code outlive the counts, at the rhythm of the daily sweep', () => {
    const { store, db } = seed();
    const DAYS = 86_400_000;
    const dayStart = Date.UTC(2026, 11, 19);
    begin(store, 1, 'net-old');
    store.addReport('abcdefghjk', 'other', 'x', 'r1', START, 'net-old');
    store.setPublished('u1', 'a1', true, START);
    store.addReport('abcdefghjk', 'other', 'x', 'r2', START, 'net-old');
    store.issueCode('a@x.com', 'net-old', 'req', 'h', START, 'digest');
    // Whatever the phase of the sweep in its day, nothing names the network four days after its day began.
    for (const phase of [0, 1, 12 * 3_600_000, DAYS - 1]) {
      const { store: other, db: otherDb } = seed();
      other.setPublished('u1', 'a1', true, START);
      begin(other, 1, 'net-old');
      other.addReport('abcdefghjk', 'other', 'x', 'r1', START, 'net-old');
      other.issueCode('a@x.com', 'net-old', 'req', 'h', START, 'digest');
      for (let sweepAt = dayStart + phase; sweepAt <= dayStart + 4 * DAYS; sweepAt += DAYS)
        other.sweep(sweepAt);
      const named = [
        'SELECT COUNT(*) AS n FROM turns WHERE net IS NOT NULL',
        'SELECT COUNT(*) AS n FROM reports WHERE net IS NOT NULL',
        "SELECT COUNT(*) AS n FROM codes WHERE net = 'net-old'",
        "SELECT COUNT(*) AS n FROM code_days WHERE net = 'net-old'",
        "SELECT COUNT(*) AS n FROM visitor_daily WHERE net = 'net-old'",
        "SELECT COUNT(*) AS n FROM net_daily WHERE net = 'net-old'",
        "SELECT COUNT(*) AS n FROM unit_days WHERE key = 'n:net-old'",
        "SELECT COUNT(*) AS n FROM report_days WHERE net = 'net-old'",
      ].map((query) => (otherDb.prepare(query).get() as { n: number }).n);
      expect(named, `phase ${phase}`).toEqual(named.map(() => 0));
    }
    void db;
    store.sweep(dayStart);
    // Within the first days the counts are still there.
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM turns WHERE net IS NOT NULL').get() as TAny).n,
    ).toBe(1);
  });

  it('moves the counts of an owner from before digests to the digest, and writes the takedown', () => {
    const { store, db } = seed();
    begin(store, 1);
    store.recordUnits(id(1), 1_234, START);
    db.exec("UPDATE users SET suspended = 1 WHERE id = 'u1'");
    store.setPublished('u1', 'a1', true, START);
    expect(store.listAgents('u1', START).messagesToday).toBe(1);
    store.deleteAccount('u1', START, 'digest-a');
    const rows = (table: string) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
    expect(rows('owner_daily')).toContain('digest-a');
    expect(rows('owner_daily')).not.toContain('"u1"');
    expect(rows('unit_days')).toContain('o:digest-a');
    expect(rows('unit_days')).not.toContain('o:u1');
    expect(rows('agent_days')).toContain('digest-a');
    expect(rows('owner_holds')).toContain('digest-a');
    expect(rows('gone_agents')).toContain('"owner_key":"digest-a"');
    // Signing up again with the address starts taken down, with the counts still counted.
    store.issueCode('a@x.com', 'net', 'req', 'hash', START + 1, 'digest-a');
    store.redeemCode('a@x.com', 'req', 'hash', 's', 'u2', START + 1, 'digest-a');
    expect(
      (db.prepare("SELECT suspended FROM users WHERE email = 'a@x.com'").get() as TAny).suspended,
    ).toBe(1);
  });
});
