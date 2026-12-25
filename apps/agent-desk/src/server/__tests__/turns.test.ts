import { describe, expect, it } from 'vitest';

import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { LIMITS } from '../../shared/contract';
import { STALE_TURN_MS, createStore } from '../store';
import { START, harness, makeAgent, newTurnId, publishAgent, type TAny } from './helpers';

const SEARCH = { name: 'search_knowledge', arguments: { query: 'hours' } };
const LEAVE = {
  name: 'leave_message',
  arguments: { name: 'Jo', contact: 'jo@x.com', note: 'Please call' },
};
const leaveScript = () => [{ calls: [SEARCH, LEAVE] }, { output: 'I passed it on.' }];
const count = (h: ReturnType<typeof harness>, table: string) =>
  (h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

async function setup() {
  const h = harness();
  const cookie = await h.signIn('owner@x.com');
  const agent = await makeAgent(h, cookie);
  await publishAgent(h, cookie, agent.id);
  await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
    cookie,
    body: { title: 'Hours', text: 'We open at eight.' },
  });
  const path = `/api/public/${agent.slug}/messages`;
  const say = (text: string, extra: Record<string, unknown> = {}) =>
    h.call('POST', path, { body: { text, turnId: newTurnId(), ...extra } });
  const read = (id: string) => h.call('GET', `/api/turns/${id}`);
  const decide = (id: string, body: unknown) =>
    h.call('POST', `/api/turns/${id}/decision`, { body });
  const confirmed = async () => {
    h.platform.state.script = leaveScript;
    const sent = await say('tell the owner');
    expect((await read(sent.body.id)).body.status).toBe('confirm');
    h.mails.length = 0;
    return sent.body.id as string;
  };
  return { h, cookie, agent, say, read, decide, confirmed, path };
}

describe('a send that comes too late', () => {
  it('stores and mails nothing when the run no longer waits, and the turn ends failed', async () => {
    const { h, decide, confirmed } = await setup();
    const id = await confirmed();
    h.platform.state.expired.add(id);
    const late = await decide(id, { approve: true });
    expect(late.status).toBe(200);
    expect(late.body).toMatchObject({ status: 'failed', error: 'unavailable' });
    expect(late.body.steps.some((step: TAny) => step.kind === 'message')).toBe(false);
    expect(count(h, 'left_messages')).toBe(0);
    expect(h.mails).toHaveLength(0);
  });

  it('keeps the sent message when the run ends between the claim and the answer', async () => {
    const { h, decide, confirmed } = await setup();
    const id = await confirmed();
    h.platform.state.onAnswer = (run) => h.platform.state.expired.add(run);
    const decided = await decide(id, { approve: true });
    expect(decided.body.status).toBe('failed');
    expect(decided.body.steps).toContainEqual({ kind: 'message', sent: true });
    expect(count(h, 'left_messages')).toBe(1);
    expect(h.mails).toHaveLength(1);
  });

  it('turns away a decision for an agent unpublished or taken down meanwhile', async () => {
    const { h, cookie, agent, decide, confirmed } = await setup();
    const id = await confirmed();
    await h.call('PUT', `/api/agents/${agent.id}/published`, {
      cookie,
      body: { published: false },
    });
    expect((await decide(id, { approve: true })).status).toBe(404);
    await h.call('PUT', `/api/agents/${agent.id}/published`, { cookie, body: { published: true } });
    h.deps.store.setSuspended(agent.slug, true, false, START);
    expect((await decide(id, { approve: true })).status).toBe(404);
    expect(count(h, 'left_messages')).toBe(0);
    expect(h.mails).toHaveLength(0);
    h.deps.store.setSuspended(agent.slug, false, false, START);
    expect((await decide(id, { approve: true })).body.status).toBe('done');
  });

  it('still lets the owner finish a try-out of an unpublished agent', async () => {
    const { h, cookie, agent, read, decide } = await setup();
    h.platform.state.script = leaveScript;
    const tried = await h.call('POST', `/api/agents/${agent.id}/try`, {
      cookie,
      body: { text: 'x' },
    });
    await read(tried.body.id);
    await h.call('PUT', `/api/agents/${agent.id}/published`, {
      cookie,
      body: { published: false },
    });
    expect((await decide(tried.body.id, { approve: true })).body.status).toBe('done');
  });

  it('turns a refusal for the platform’s day while answering into the service limit', async () => {
    const { h, decide, confirmed } = await setup();
    const id = await confirmed();
    h.platform.state.refuseAnswerQuota = true;
    h.platform.state.dailyUnitLimit = 10;
    h.platform.state.units = 10;
    expect((await decide(id, { approve: true })).body).toMatchObject({
      status: 'failed',
      error: 'service_daily_limit',
    });
    expect(count(h, 'left_messages')).toBe(1);
  });

  it('leaves the turn open when the platform is only busy, and a later read finishes it', async () => {
    const { h, read, say } = await setup();
    h.platform.state.script = () => [{ calls: [SEARCH] }, { output: 'Done.' }];
    const sent = await say('hello');
    h.platform.state.refuseAnswerQuota = true;
    h.sleeps.length = 0;
    const busy = await read(sent.body.id);
    expect(busy.status).toBe(503);
    expect(h.sleeps).toEqual([1_000, 1_500, 1_500]);
    expect(h.db.prepare('SELECT status FROM turns WHERE id = ?').get(sent.body.id)).toEqual({
      status: 'working',
    });
    h.platform.state.refuseAnswerQuota = false;
    expect((await read(sent.body.id)).body).toMatchObject({ status: 'done', reply: 'Done.' });
  });

  it('answers once the platform has room again while pausing', async () => {
    const { h, read, say } = await setup();
    h.platform.state.script = () => [{ calls: [SEARCH] }, { output: 'Done.' }];
    const sent = await say('hello');
    h.platform.state.refuseAnswerQuotaTimes = 2;
    expect((await read(sent.body.id)).body.status).toBe('done');
  });

  it('keeps a message never submitted, instead of failing it, when its run is not found', async () => {
    const { h, cookie, agent, read } = await setup();
    const record = (await h.deps.store.agentBySlug(agent.slug, START))!;
    const turnId = newTurnId();
    await h.deps.store.beginTurn({
      agentId: record.id,
      newConversationId: 'conversation-three-xxxx',
      turnId,
      text: 'Never sent',
      tryout: false,
      now: START,
    });
    expect((await read(turnId)).body.status).toBe('working');
    expect((await h.call('GET', '/api/agents', { cookie })).body.messagesToday).toBe(1);
    h.clock.now = START + STALE_TURN_MS + 1;
    expect((await read(turnId)).body).toMatchObject({ status: 'failed', error: 'unavailable' });
    expect((await h.call('GET', '/api/agents', { cookie })).body.messagesToday).toBe(0);
  });
});

describe('the same message again', () => {
  it('finds the same turn and counts once', async () => {
    const { h, cookie, agent, say } = await setup();
    const turnId = newTurnId();
    const first = await say('Hello', { turnId });
    const again = await say('Hello', { turnId });
    expect(again.status).toBe(202);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.conversationId).toBe(first.body.conversationId);
    expect(h.platform.state.putCalls).toBe(1);
    const sameConversation = await say('Hello', {
      turnId,
      conversationId: first.body.conversationId,
    });
    expect(sameConversation.body.id).toBe(first.body.id);
    expect((await h.call('GET', '/api/agents', { cookie })).body.messagesToday).toBe(1);
    expect((await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.messagesToday).toBe(1);
  });

  it('refuses the id with other words, another conversation or another agent', async () => {
    const { h, cookie, say } = await setup();
    const turnId = newTurnId();
    const first = await say('Hello', { turnId });
    expect((await say('Something else', { turnId })).status).toBe(400);
    expect((await say('Hello', { turnId, conversationId: 'another-conversation' })).status).toBe(
      400,
    );
    const other = await makeAgent(h, cookie, { name: 'Other' });
    await publishAgent(h, cookie, other.id);
    const elsewhere = await h.call('POST', `/api/public/${other.slug}/messages`, {
      body: { text: 'Hello', turnId },
    });
    expect(elsewhere.status).toBe(400);
    expect(first.status).toBe(202);
  });

  it('needs an id of the length the page makes', async () => {
    const { h, path } = await setup();
    for (const turnId of [undefined, 7, 'short', 'x'.repeat(65), 'has spaces in it 1234567']) {
      const r = await h.call('POST', path, { body: { text: 'Hello', turnId } });
      expect(r.status, String(turnId)).toBe(400);
    }
  });

  it('submits the run when the first try never reached the platform', async () => {
    const { h, agent, say } = await setup();
    const turnId = newTurnId();
    const record = (await h.deps.store.agentBySlug(agent.slug, START))!;
    await h.deps.store.beginTurn({
      agentId: record.id,
      newConversationId: 'conversation-one-xxxxxx',
      turnId,
      text: 'Hello',
      tryout: false,
      now: START,
    });
    expect(h.platform.state.putCalls).toBe(0);
    const again = await say('Hello', { turnId });
    expect(again.status).toBe(202);
    expect(h.platform.state.putCalls).toBe(1);
    expect(h.platform.runs.has(turnId)).toBe(true);
    expect(record.messagesToday).toBe(0);
    expect((await h.deps.store.agentBySlug(agent.slug, START))?.messagesToday).toBe(1);
    await say('Hello', { turnId });
    expect(h.platform.state.putCalls).toBe(1);
  });

  it('does not submit a run that was submitted before and has moved on', async () => {
    const { h, say, read } = await setup();
    const turnId = newTurnId();
    h.platform.state.script = () => [{ output: 'Hi.' }];
    await say('Hello', { turnId });
    await read(turnId);
    const again = await say('Hello', { turnId });
    expect(again.body).toMatchObject({ status: 'done', reply: 'Hi.' });
    expect(h.platform.state.putCalls).toBe(1);
  });

  it('gives a message back to both counts when a turn never submitted is given up', async () => {
    const { h, cookie, agent, say } = await setup();
    const record = (await h.deps.store.agentBySlug(agent.slug, START))!;
    const first = await h.deps.store.beginTurn({
      agentId: record.id,
      newConversationId: 'conversation-two-xxxxxx',
      turnId: newTurnId(),
      text: 'Lost',
      tryout: false,
      now: START,
    });
    if (first.kind !== 'ok') throw new Error('refused');
    expect((await h.call('GET', '/api/agents', { cookie })).body.messagesToday).toBe(1);
    h.clock.now = START + STALE_TURN_MS + 1;
    const next = await say('Again', { conversationId: first.conversationId });
    expect(next.status).toBe(202);
    expect((await h.call('GET', '/api/agents', { cookie })).body.messagesToday).toBe(1);
    expect((await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.messagesToday).toBe(1);
    expect(
      (
        h.db
          .prepare('SELECT messages FROM conversations WHERE id = ?')
          .get(first.conversationId) as {
          messages: number;
        }
      ).messages,
    ).toBe(1);
  });

  it('keeps the count when a given-up turn had been submitted', async () => {
    const { h, cookie, say } = await setup();
    h.platform.state.script = () => [{ pause: true }];
    const first = await say('Slow');
    h.clock.now = START + STALE_TURN_MS + 1;
    await say('Next', { conversationId: first.body.conversationId });
    expect((await h.call('GET', '/api/agents', { cookie })).body.messagesToday).toBe(2);
  });
});

describe('the owner’s total', () => {
  it('is listed with the agents, deleted agents included', async () => {
    const { h, cookie, agent, say } = await setup();
    await say('one');
    await say('two');
    const listed = await h.call('GET', '/api/agents', { cookie });
    expect(listed.body.messagesToday).toBe(2);
    expect(listed.body.agents).toHaveLength(1);
    await h.call('DELETE', `/api/agents/${agent.id}`, { cookie });
    const after = await h.call('GET', '/api/agents', { cookie });
    expect(after.body).toMatchObject({ agents: [], messagesToday: 2 });
    expect(LIMITS.ownerMessagesPerDay).toBeGreaterThan(2);
  });
});

describe('taking down an owner', () => {
  it('hides every agent of the owner and those published later, until lifted', async () => {
    const { h, cookie, agent } = await setup();
    const second = await makeAgent(h, cookie, { name: 'Second' });
    await publishAgent(h, cookie, second.id);
    const url = `/api/operator/agents/${agent.slug}`;
    const call = (body: unknown) =>
      h.call('POST', url, {
        body,
        origin: false,
        headers: { authorization: 'Bearer operator-token-value' },
      });
    expect((await call({ suspended: true, owner: 'yes' })).status).toBe(400);
    expect((await call({ suspended: true, owner: true })).body).toEqual({
      slug: agent.slug,
      suspended: true,
      owner: true,
    });
    for (const slug of [agent.slug, second.slug])
      expect((await h.call('GET', `/api/public/${slug}`)).status).toBe(404);
    const listed = await h.call('GET', '/api/agents', { cookie });
    expect(listed.body.agents.every((a: TAny) => a.suspended)).toBe(true);
    await h.call('DELETE', `/api/agents/${second.id}`, { cookie });
    const fresh = await makeAgent(h, cookie, { name: 'Fresh' });
    await publishAgent(h, cookie, fresh.id);
    expect((await h.call('GET', `/api/public/${fresh.slug}`)).status).toBe(404);
    expect((await call({ suspended: false, owner: true })).body.owner).toBe(true);
    expect((await h.call('GET', `/api/public/${agent.slug}`)).status).toBe(200);
    expect((await h.call('GET', `/api/public/${fresh.slug}`)).status).toBe(200);
  });

  it('is separate from taking down one agent', async () => {
    const { h, cookie, agent } = await setup();
    const second = await makeAgent(h, cookie, { name: 'Second' });
    await publishAgent(h, cookie, second.id);
    h.deps.store.setSuspended(agent.slug, true, false, START);
    h.deps.store.setSuspended(agent.slug, true, true, START);
    h.deps.store.setSuspended(agent.slug, false, true, START);
    expect((await h.call('GET', `/api/public/${second.slug}`)).status).toBe(200);
    expect((await h.call('GET', `/api/public/${agent.slug}`)).status).toBe(404);
  });
});

describe('a submit that finds its run already there', () => {
  it('takes it as its own, also when the words differ', async () => {
    const { h, agent, say } = await setup();
    const turnId = newTurnId();
    h.platform.runs.set(turnId, {
      id: turnId,
      status: 'running',
      request: { input: 'something else' },
      body: 'something else',
      plan: [{ output: 'Hi.' }],
      steps: [],
      answered: [],
    });
    const sent = await say('Hello', { turnId });
    expect(sent.status).toBe(202);
    expect(h.db.prepare('SELECT submitted FROM turns WHERE id = ?').get(turnId)).toEqual({
      submitted: 1,
    });
    expect(agent.slug).toBeTruthy();
  });
});

describe('an older database', () => {
  const V1 = [
    'CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    'CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)',
    'CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
    'CREATE TABLE codes (email TEXT PRIMARY KEY, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL)',
    'CREATE TABLE code_days (email TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (email, day))',
    'CREATE TABLE agents (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, purpose TEXT NOT NULL, greeting TEXT NOT NULL, starters TEXT NOT NULL, locale TEXT NOT NULL, accent TEXT NOT NULL, takes_messages INTEGER NOT NULL, published INTEGER NOT NULL, suspended INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
    'CREATE TABLE knowledge (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, chars INTEGER NOT NULL, source_url TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
    'CREATE TABLE conversations (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, tryout INTEGER NOT NULL, opening TEXT NOT NULL, messages INTEGER NOT NULL, created_at INTEGER NOT NULL, last_at INTEGER NOT NULL)',
    'CREATE TABLE turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL, text TEXT NOT NULL, reply TEXT, error TEXT, steps TEXT NOT NULL, draft TEXT, decision TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
    'CREATE TABLE left_messages (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL, note TEXT NOT NULL, read INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE (turn_id, tool_call_id))',
    'CREATE TABLE owner_daily (owner_id TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, PRIMARY KEY (owner_id, day))',
    'CREATE TABLE daily (agent_id TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL DEFAULT 0, notices INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (agent_id, day))',
  ];

  function versionOne() {
    const { sql, db } = nodeSql();
    for (const statement of V1) sql.run(statement);
    sql.run("INSERT INTO meta VALUES ('schema_version', '1')");
    sql.run("INSERT INTO users VALUES ('u1', 'owner@x.com', 1)");
    sql.run("INSERT INTO sessions VALUES ('s1', 'u1', 1, ?)", START + 1_000_000);
    sql.run("INSERT INTO codes VALUES ('owner@x.com', 'h', 1, 2, 0, 0)");
    sql.run("INSERT INTO code_days VALUES ('owner@x.com', '2026-12-19', 1)");
    sql.run(
      "INSERT INTO agents VALUES ('a1', 'u1', 'abcdefghjk', 'Mina', 'Bakery', 'Hi', '[]', 'en', 'ink', 1, 1, 0, 1, 1)",
    );
    sql.run(
      "INSERT INTO knowledge VALUES ('k1', 'a1', 'Hours', 'We open at eight.', 17, NULL, 1, 1)",
    );
    sql.run("INSERT INTO conversations VALUES ('c1', 'a1', 0, 'Hello', 1, ?, ?)", START, START);
    sql.run(
      "INSERT INTO turns VALUES ('t1', 'c1', 'a1', 'working', 'Hello', NULL, NULL, '[]', NULL, NULL, ?, ?)",
      START,
      START,
    );
    sql.run(
      "INSERT INTO left_messages VALUES ('m1', 'a1', 'c1', 't0', 'call', 'Jo', 'jo', 'note', 0, 1)",
    );
    sql.run("INSERT INTO owner_daily VALUES ('u1', '2026-12-19', 1)");
    sql.run("INSERT INTO daily VALUES ('a1', '2026-12-19', 1, 0, 0)");
    return { sql, db };
  }

  it('is migrated in place and keeps its data', () => {
    const { sql, db } = versionOne();
    const store = createStore(sql);
    expect(
      (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as TAny).value,
    ).toBe('7');
    const agent = store.getAgent('u1', 'a1', START);
    expect(agent).toMatchObject({
      name: 'Mina',
      published: true,
      suspended: false,
      messagesToday: 1,
    });
    expect(store.listKnowledge('u1', 'a1', START)).toHaveLength(1);
    expect(store.getSession('s1', START)?.email).toBe('owner@x.com');
    expect(store.listMessages('u1', 'a1', undefined, START)?.messages).toHaveLength(1);
    expect(store.getTurn('t1')).toMatchObject({ status: 'working', submitted: true });
    expect(store.listAgents('u1', START).messagesToday).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM codes').get() as TAny).n).toBe(0);
  });

  it('works afterwards: codes per request, owner takedown, a new turn', () => {
    const { sql } = versionOne();
    const store = createStore(sql);
    expect(store.issueCode('owner@x.com', 'net', 'request', 'h', START)).toBe('ok');
    expect(
      store.redeemCode('owner@x.com', 'request', 'h', 'new-session', 'unused', START).kind,
    ).toBe('ok');
    expect(store.setSuspended('abcdefghjk', true, true, START)).toBe(true);
    expect(store.getAgent('u1', 'a1', START)?.suspended).toBe(true);
    store.setSuspended('abcdefghjk', false, true, START);
    const begun = store.beginTurn({
      agentId: 'a1',
      newConversationId: 'c2',
      turnId: 't2',
      text: 'Again',
      tryout: false,
      now: START,
    });
    expect(begun.kind).toBe('ok');
    expect(store.getTurn('t2')?.submitted).toBe(false);
  });

  it('also migrates a database of the second version, keeping its data', () => {
    const { sql, db } = nodeSql();
    const second = V1.map((statement) => {
      if (statement.startsWith('CREATE TABLE users'))
        return statement.replace(
          'created_at INTEGER NOT NULL)',
          'created_at INTEGER NOT NULL, suspended INTEGER NOT NULL DEFAULT 0)',
        );
      if (statement.startsWith('CREATE TABLE codes'))
        return 'CREATE TABLE codes (email TEXT NOT NULL, net TEXT NOT NULL, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL, PRIMARY KEY (email, net))';
      if (statement.startsWith('CREATE TABLE code_days'))
        return 'CREATE TABLE code_days (email TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (email, net, day))';
      if (statement.startsWith('CREATE TABLE turns'))
        return statement.replace(
          'updated_at INTEGER NOT NULL)',
          'updated_at INTEGER NOT NULL, submitted INTEGER NOT NULL DEFAULT 1)',
        );
      return statement;
    });
    second.push(
      'CREATE TABLE guess_days (email TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (email, net, day))',
    );
    for (const statement of second) sql.run(statement);
    sql.run("INSERT INTO meta VALUES ('schema_version', '2')");
    sql.run("INSERT INTO users VALUES ('u1', 'owner@x.com', 1, 1)");
    sql.run("INSERT INTO sessions VALUES ('s1', 'u1', 1, ?)", START + 1_000_000);
    sql.run("INSERT INTO codes VALUES ('owner@x.com', 'n', 'h', 1, 2, 0, 0)");
    sql.run("INSERT INTO code_days VALUES ('owner@x.com', 'n', '2026-12-19', 1)");
    sql.run("INSERT INTO guess_days VALUES ('owner@x.com', 'n', '2026-12-19', 3)");
    sql.run(
      "INSERT INTO agents VALUES ('a1', 'u1', 'abcdefghjk', 'Mina', 'Bakery', 'Hi', '[]', 'en', 'ink', 1, 1, 0, 1, 1)",
    );
    sql.run("INSERT INTO conversations VALUES ('c1', 'a1', 0, 'Hello', 1, ?, ?)", START, START);
    sql.run(
      "INSERT INTO turns VALUES ('t1', 'c1', 'a1', 'working', 'Hello', NULL, NULL, '[]', NULL, NULL, ?, ?, 0)",
      START,
      START,
    );
    const store = createStore(sql);
    expect(
      (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as TAny).value,
    ).toBe('7');
    expect(store.getAgent('u1', 'a1', START)).toMatchObject({ name: 'Mina', suspended: true });
    expect(store.getTurn('t1')).toMatchObject({ status: 'working', submitted: false });
    expect(store.getSession('s1', START)?.email).toBe('owner@x.com');
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'guess_days'").all()).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM codes').get() as TAny).n).toBe(0);
    expect(store.issueCode('owner@x.com', 'n', 'request', 'h', START)).toBe('ok');
    expect(store.redeemCode('owner@x.com', 'request', 'h', 's2', 'u2', START).kind).toBe('ok');
  });

  it('also migrates a database of the third version, keeping its data', () => {
    const { sql, db } = nodeSql();
    const third = V1.map((statement) => {
      if (statement.startsWith('CREATE TABLE users'))
        return statement.replace(
          'created_at INTEGER NOT NULL)',
          'created_at INTEGER NOT NULL, suspended INTEGER NOT NULL DEFAULT 0)',
        );
      if (statement.startsWith('CREATE TABLE codes'))
        return 'CREATE TABLE codes (request TEXT PRIMARY KEY, email TEXT NOT NULL, net TEXT NOT NULL, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL)';
      if (statement.startsWith('CREATE TABLE code_days'))
        return 'CREATE TABLE code_days (email TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (email, net, day))';
      if (statement.startsWith('CREATE TABLE turns'))
        return statement.replace(
          'updated_at INTEGER NOT NULL)',
          'updated_at INTEGER NOT NULL, submitted INTEGER NOT NULL DEFAULT 1)',
        );
      return statement;
    });
    for (const statement of third) sql.run(statement);
    sql.run("INSERT INTO meta VALUES ('schema_version', '3')");
    sql.run("INSERT INTO users VALUES ('u1', 'owner@x.com', 1, 0)");
    sql.run("INSERT INTO sessions VALUES ('s1', 'u1', 1, ?)", START + 1_000_000);
    sql.run("INSERT INTO codes VALUES ('request', 'owner@x.com', 'n', 'h', 1, 2, 0, 0)");
    sql.run("INSERT INTO code_days VALUES ('owner@x.com', 'n', '2026-12-19', 1)");
    sql.run(
      "INSERT INTO agents VALUES ('a1', 'u1', 'abcdefghjk', 'Mina', 'Bakery', 'Hi', '[]', 'ko', 'ink', 1, 1, 0, 1, 5)",
    );
    sql.run(
      "INSERT INTO agents VALUES ('a2', 'u1', 'bcdefghjkm', 'Eve', 'Pub', 'Hi', '[]', 'en', 'ink', 1, 0, 0, 1, 5)",
    );
    sql.run("INSERT INTO knowledge VALUES ('k1', 'a1', 'Hours', 'Open at eight.', 14, NULL, 1, 1)");
    sql.run("INSERT INTO conversations VALUES ('c1', 'a1', 0, 'Hello', 1, ?, ?)", START, START);
    sql.run(
      "INSERT INTO turns VALUES ('t1', 'c1', 'a1', 'done', 'Hello', 'Hi there', NULL, '[]', NULL, NULL, ?, ?, 1)",
      START,
      START,
    );
    sql.run(
      "INSERT INTO left_messages VALUES ('m1', 'a1', 'c1', 't1', 'call', 'Jo', 'jo', 'note', 0, 1)",
    );
    sql.run("INSERT INTO owner_daily VALUES ('u1', '2026-12-19', 3)");
    sql.run("INSERT INTO daily VALUES ('a1', '2026-12-19', 3, 0, 0)");
    const store = createStore(sql);
    expect(
      (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as TAny).value,
    ).toBe('7');
    // What was there is there, with the new columns filled in from what is known.
    expect(store.getAgent('u1', 'a1', START)).toMatchObject({
      name: 'Mina',
      timeZone: 'Asia/Seoul',
      published: true,
      publishedAt: 5,
    });
    expect(store.getAgent('u1', 'a2', START)).toMatchObject({ timeZone: 'UTC', published: false });
    expect(store.getTurn('t1')).toMatchObject({ status: 'done', reply: 'Hi there', cut: false });
    expect(store.listKnowledge('u1', 'a1', START)?.[0]).toMatchObject({
      title: 'Hours',
      cut: false,
    });
    expect(store.listMessages('u1', 'a1', undefined, START)?.messages).toHaveLength(1);
    expect(store.getSession('s1', START)?.email).toBe('owner@x.com');
    expect(store.listAgents('u1', START).messagesToday).toBe(3);
    // The new tables work: the day's counts per address, a network and a report.
    expect(store.issueCode('owner@x.com', 'n', 'again', 'h', START, 'digest')).toBe('ok');
    expect(
      store.beginTurn({
        agentId: 'a1',
        newConversationId: 'c2',
        turnId: 't2',
        text: 'More',
        tryout: false,
        net: 'net-digest',
        now: START,
      }).kind,
    ).toBe('ok');
    expect(store.addReport('abcdefghjk', 'other', 'x', 'r1', START).kind).toBe('ok');
    expect(store.listReports(undefined).reports).toHaveLength(1);
  });

  it('also migrates a database of the fourth version, keeping its data', () => {
    const { sql, db } = nodeSql();
    createStore(sql);
    // Turn it back into a store of the fourth version: what the fifth added is taken away.
    sql.run('ALTER TABLE agents DROP COLUMN zone_chosen');
    sql.run('ALTER TABLE turns DROP COLUMN units');
    sql.run('ALTER TABLE turns DROP COLUMN settled');
    sql.run('ALTER TABLE turns DROP COLUMN held');
    sql.run('ALTER TABLE turns DROP COLUMN handed');
    sql.run('ALTER TABLE turns DROP COLUMN tried_at');
    sql.run('ALTER TABLE turns DROP COLUMN outcome_action');
    sql.run('ALTER TABLE turns DROP COLUMN outcome_enough');
    sql.run('ALTER TABLE turns DROP COLUMN submissions');
    sql.run('ALTER TABLE reports DROP COLUMN net');
    for (const table of [
      'gone_agents',
      'owner_holds',
      'report_days',
      'refund_days',
      'tryout_net_daily',
      'agent_days',
      'unit_days',
    ])
      sql.run(`DROP TABLE ${table}`);
    sql.run("UPDATE meta SET value = '4' WHERE key = 'schema_version'");
    sql.run("INSERT INTO users (id, email, created_at, key) VALUES ('u1', 'owner@x.com', 1, 'k1')");
    sql.run(
      "INSERT INTO agents (id, owner_id, slug, name, purpose, greeting, starters, locale, accent, takes_messages, published, suspended, created_at, updated_at, time_zone, published_at) VALUES ('a1', 'u1', 'abcdefghjk', 'Mina', 'Bakery', 'Hi', '[]', 'en', 'ink', 1, 1, 0, 1, 5, 'Europe/Berlin', 5)",
    );
    sql.run(
      "INSERT INTO reports (id, agent_id, slug, agent_name, greeting, owner_id, reason, detail, created_at) VALUES ('r1', 'a1', 'abcdefghjk', 'Mina', 'Hi', 'u1', 'other', 'x', ?)",
      START,
    );
    const store = createStore(sql);
    expect(
      (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as TAny).value,
    ).toBe('7');
    expect(store.getAgent('u1', 'a1', START)).toMatchObject({
      name: 'Mina',
      timeZone: 'Europe/Berlin',
      zoneChosen: false,
      published: true,
    });
    expect(store.listReports(undefined).reports.map((report) => report.id)).toEqual(['r1']);
    // The tables of the new version work: a deleted agent is remembered, a network's reports counted.
    expect(store.deleteAgent('u1', 'a1', START)).toBe(true);
    expect(store.addReport('abcdefghjk', 'other', 'y', 'r2', START, 'net-1').kind).toBe('ok');
  });

  it('is migrated once and opens again unchanged', () => {
    const { sql, db } = versionOne();
    createStore(sql);
    createStore(sql);
    expect(
      (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as TAny).value,
    ).toBe('7');
    expect(createStore(sql).getAgent('u1', 'a1', START)?.name).toBe('Mina');
  });

  it('adds run deletion fences to a store from the preceding version', () => {
    const { sql, db } = nodeSql();
    createStore(sql);
    sql.run('DROP TABLE run_deletions');
    sql.run('DROP TABLE deleted_run_ids');
    sql.run('ALTER TABLE turns DROP COLUMN submissions');
    sql.run("UPDATE meta SET value = '6' WHERE key = 'schema_version'");
    const store = createStore(sql);
    expect(store.ping()).toBe(7);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'run_deletions'").get(),
    ).toBeDefined();
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'deleted_run_ids'").get(),
    ).toBeDefined();
  });

  it('refuses a store written by a newer version', () => {
    const { sql } = nodeSql();
    createStore(sql);
    sql.run("UPDATE meta SET value = '8' WHERE key = 'schema_version'");
    expect(() => createStore(sql)).toThrow(/newer version/u);
  });
});
