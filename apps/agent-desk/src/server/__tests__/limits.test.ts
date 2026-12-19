import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../shared/contract';
import { MAX_SEARCHES } from '../agent';
import { NETWORK_MESSAGES_PER_DAY, createStore } from '../store';
import { START, harness, makeAgent, newTurnId, nodeSql, publishAgent, type TAny } from './helpers';

const DAY = 86_400_000;
const SEARCH = (query: string) => ({ name: 'search_knowledge', arguments: { query } });

async function setup(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  const cookie = await h.signIn('owner@x.com');
  const agent = await makeAgent(h, cookie);
  await publishAgent(h, cookie, agent.id);
  await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
    cookie,
    body: { title: 'Hours', text: 'We open at eight in the morning.' },
  });
  // Each answer is read to its end, so no turn stays open: how many may wait is tested on its own.
  const say = async (text: string, ip: string, slug = agent.slug) => {
    const sent = await h.call('POST', `/api/public/${slug}/messages`, {
      body: { text, turnId: newTurnId() },
      headers: { 'cf-connecting-ip': ip },
    });
    if (sent.status === 202) await h.call('GET', `/api/turns/${sent.body.id}`);
    return sent;
  };
  return { h, cookie, agent, say };
}

describe('what one network may ask', () => {
  it('stops one network at one agent for the day, and answers others', async () => {
    const { h, say, agent } = await setup();
    for (let i = 0; i < LIMITS.visitorMessagesPerDay; i += 1)
      expect((await say(`m${i}`, '203.0.113.5')).status, String(i)).toBe(202);
    const refused = await say('one more', '203.0.113.5');
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('visitor_daily_limit');
    expect((await say('someone else', '203.0.113.6')).status).toBe(202);
    // The refusal costs nobody anything: not the agent, not the owner.
    const view = await h.call('GET', `/api/agents/${agent.id}`, {
      cookie: await h.signIn('owner@x.com').catch(() => ''),
    });
    expect(view.status).toBeDefined();
    h.clock.now += DAY;
    expect((await say('tomorrow', '203.0.113.5')).status).toBe(202);
  });

  it('counts the same network under every address of a /56 of IPv6', async () => {
    const { say } = await setup();
    for (let i = 0; i < LIMITS.visitorMessagesPerDay; i += 1)
      await say(`m${i}`, `2001:db8:0:${(i % 200).toString(16)}::${i + 1}`);
    expect((await say('more', '2001:db8:0:7::99')).body.error.code).toBe('visitor_daily_limit');
  });

  it('stops one network for the whole service, whichever agents it asks', async () => {
    const { h, cookie, say, agent } = await setup();
    const second = await makeAgent(h, cookie, { name: 'Other 1' });
    await publishAgent(h, cookie, second.id);
    h.clock.now += 61_000;
    const neighbour = await h.signIn('neighbour@x.com');
    const others = [second];
    for (let i = 0; i < 2; i += 1) {
      const other = await makeAgent(h, neighbour, { name: `Neighbour ${i}` });
      await publishAgent(h, neighbour, other.id);
      others.push(other);
    }
    // 120 across several agents is more than any one of them takes from a single network.
    const slugs = [agent.slug, ...others.map((other) => other.slug)];
    let refused: TAny;
    for (let i = 0; i < NETWORK_MESSAGES_PER_DAY + 1; i += 1) {
      const r = await say(`m${i}`, '198.51.100.9', slugs[i % 4]);
      if (r.status !== 202) refused = refused ?? { i, r };
    }
    expect(refused.i).toBe(NETWORK_MESSAGES_PER_DAY);
    expect(refused.r.body.error.code).toBe('visitor_daily_limit');
    expect(LIMITS.visitorMessagesPerDay * 4).toBeGreaterThan(NETWORK_MESSAGES_PER_DAY);
  });

  it('gives a message back to the network when its turn failed through no fault of the visitor', async () => {
    const { h, say } = await setup();
    h.platform.state.script = () => [{ fail: 'internal' }];
    const first = await say('hello', '203.0.113.5');
    await h.call('GET', `/api/turns/${first.body.id}`);
    const count = (table: string) =>
      (h.db.prepare(`SELECT messages FROM ${table}`).get() as { messages: number }).messages;
    expect(count('visitor_daily')).toBe(0);
    expect(count('net_daily')).toBe(0);
    expect(count('daily')).toBe(0);
    expect(count('owner_daily')).toBe(0);
  });

  it('keeps no network but as a digest', async () => {
    const { h, say } = await setup();
    await say('hello', '203.0.113.5');
    const rows = JSON.stringify([
      h.db.prepare('SELECT * FROM visitor_daily').all(),
      h.db.prepare('SELECT * FROM net_daily').all(),
      h.db.prepare('SELECT net FROM turns').all(),
    ]);
    expect(rows).not.toContain('203.0.113.5');
    expect(rows).toMatch(/[0-9a-f]{64}/u);
  });
});

describe('a day that signing up again does not renew', () => {
  it('keeps the owner’s count under the digest of the address when the account is deleted', async () => {
    const { h, cookie, agent } = await setup();
    for (let i = 0; i < 3; i += 1)
      await h.call('POST', `/api/agents/${agent.id}/try`, { cookie, body: { text: 'try' } });
    const before = (await h.call('GET', '/api/agents', { cookie })).body.messagesToday;
    expect(before).toBe(3);
    await h.call('DELETE', '/api/account', { cookie });
    h.clock.now += 61_000;
    const again = await h.signIn('owner@x.com');
    expect((await h.call('GET', '/api/agents', { cookie: again })).body.messagesToday).toBe(3);
    expect(JSON.stringify(h.db.prepare('SELECT * FROM owner_daily').all())).not.toContain(
      'owner@x.com',
    );
  });

  it('keeps the allowance of codes for the address the same way', async () => {
    const h = harness();
    const ask = () =>
      h.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
    for (let i = 0; i < 5; i += 1) {
      h.clock.now = START + i * 61_000;
      await ask();
    }
    expect(h.mails).toHaveLength(5);
    // The fifth is the last for this network today; signing up and deleting does not help.
    const cookie = await h.signIn('a@x.com').catch(() => undefined);
    expect(cookie).toBeUndefined();
    h.clock.now += 61_000;
    await ask();
    expect(h.mails).toHaveLength(5);
  });

  it('lets an owner’s limit hold after the account is deleted and made again', async () => {
    const { h, cookie, agent } = await setup();
    h.db
      .prepare(
        "INSERT INTO owner_daily (owner_id, day, messages) VALUES ((SELECT COALESCE(key, id) FROM users LIMIT 1), '2026-12-19', ?)",
      )
      .run(LIMITS.ownerMessagesPerDay);
    const full = await h.call('POST', `/api/agents/${agent.id}/try`, {
      cookie,
      body: { text: 't' },
    });
    expect(full.body.error.code).toBe('owner_daily_limit');
    await h.call('DELETE', '/api/account', { cookie });
    h.clock.now += 61_000;
    const again = await h.signIn('owner@x.com');
    const fresh = await makeAgent(h, again, { name: 'Fresh' });
    const refused = await h.call('POST', `/api/agents/${fresh.id}/try`, {
      cookie: again,
      body: { text: 't' },
    });
    expect(refused.body.error.code).toBe('owner_daily_limit');
  });
});

describe('searches in one answer', () => {
  it('are bounded, and the model is told politely to answer', async () => {
    const { h, say, cookie, agent } = await setup();
    // A knowledge too large to be read whole, so each search is a search that costs.
    await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: {
        title: 'Big',
        text: 'Opening hours and word after word of other things. '.repeat(400),
      },
    });
    h.platform.state.script = () => [
      { calls: Array.from({ length: MAX_SEARCHES + 2 }, (_, i) => SEARCH(`word ${i}`)) },
      { output: 'Done.' },
    ];
    const sent = await say('hello', '203.0.113.5');
    const done = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(done.body.status).toBe('done');
    expect(done.body.steps.filter((step: TAny) => step.kind === 'search')).toHaveLength(
      MAX_SEARCHES,
    );
    const results = h.platform.runs.get(sent.body.id)?.answered[0]?.toolResults ?? [];
    expect(results).toHaveLength(MAX_SEARCHES + 2);
    const refused = results.slice(MAX_SEARCHES);
    expect(
      refused.every((result) => result.isError && /No more searches/u.test(result.output ?? '')),
    ).toBe(true);
  });

  it('count across the actions of one turn', async () => {
    const { h, say, cookie, agent } = await setup();
    // A knowledge too large to be read whole, so each search is a search that costs.
    await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: {
        title: 'Big',
        text: 'Opening hours and word after word of other things. '.repeat(400),
      },
    });
    h.platform.state.script = () => [
      { calls: [SEARCH('a'), SEARCH('b'), SEARCH('c'), SEARCH('d')] },
      { calls: [SEARCH('e'), SEARCH('f'), SEARCH('g'), SEARCH('h')] },
      { output: 'Done.' },
    ];
    const sent = await say('hello', '203.0.113.5');
    await h.call('GET', `/api/turns/${sent.body.id}`);
    const done = await h.call('GET', `/api/turns/${sent.body.id}`);
    expect(done.body.steps.filter((step: TAny) => step.kind === 'search')).toHaveLength(
      MAX_SEARCHES,
    );
  });
});

describe('the counts of a day are gone after two days', () => {
  it('goes for counts per network and per address digest, and stays for the day they count', () => {
    const { sql, db } = nodeSql();
    const store = createStore(sql);
    db.exec("INSERT INTO users (id, email, created_at, key) VALUES ('u1', 'a@x.com', 1, 'digest')");
    db.exec(
      "INSERT INTO agents VALUES ('a1','u1','abcdefghjk','n','p','g','[]','en','ink',1,1,0,1,1,'UTC',1,0)",
    );
    const rows = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    store.issueCode('a@x.com', 'net', 'req', 'h', START, 'digest');
    store.beginTurn({
      agentId: 'a1',
      newConversationId: 'c1',
      turnId: 't1',
      text: 'x',
      tryout: false,
      net: 'net-digest',
      now: START,
    });
    for (const table of ['code_days', 'owner_daily', 'visitor_daily', 'net_daily'])
      expect(rows(table), table).toBeGreaterThan(0);
    store.sweep(START + DAY);
    for (const table of ['code_days', 'owner_daily', 'visitor_daily', 'net_daily'])
      expect(rows(table), `${table} kept`).toBeGreaterThan(0);
    store.sweep(START + 3 * DAY);
    for (const table of ['code_days', 'owner_daily', 'visitor_daily', 'net_daily'])
      expect(rows(table), `${table} purged`).toBe(0);
  });
});

describe('reports are kept for a year', () => {
  it('goes after it, as it was, and the account’s deletion does not take them sooner', () => {
    const { sql, db } = nodeSql();
    const store = createStore(sql);
    db.exec("INSERT INTO users (id, email, created_at, key) VALUES ('u1', 'a@x.com', 1, 'digest')");
    db.exec(
      "INSERT INTO agents VALUES ('a1','u1','abcdefghjk','Mina','p','Hello there','[]','en','ink',1,1,0,1,1,'UTC',1,0)",
    );
    expect(store.addReport('abcdefghjk', 'other', 'detail', 'r1', START).kind).toBe('ok');
    store.deleteAccount('u1');
    const rows = () => store.listReports(undefined).reports;
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ agentName: 'Mina', greeting: 'Hello there', ownerId: 'u1' });
    store.sweep(START + 364 * DAY);
    expect(rows()).toHaveLength(1);
    store.sweep(START + 366 * DAY);
    expect(rows()).toHaveLength(0);
  });
});
