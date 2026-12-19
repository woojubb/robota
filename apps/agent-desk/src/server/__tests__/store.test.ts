import { describe, expect, it } from 'vitest';

import {
  CODES_PER_DAY,
  CODE_LIFETIME_MS,
  CODE_RESEND_MS,
  CODE_TRIES,
  dayOf,
} from '@robota-sdk/service-kit';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { LIMITS } from '../../shared/contract';
import { SESSION_LIFETIME_MS } from '../sign-in';
import {
  HISTORY_TURNS,
  OWNER_NOTICES_PER_DAY,
  RETENTION_MS,
  STALE_TURN_MS,
  TABLES,
  createStore,
  type IDeskStore,
} from '../store';
import { START } from './helpers';

const DAY = 86_400_000;
const NET = 'net-a';
const fields = {
  name: 'Mina',
  purpose: 'Bakery',
  greeting: 'Hi',
  starters: ['a', 'b'],
  locale: 'en' as const,
  accent: 'ink' as const,
  takesMessages: true,
  timeZone: 'UTC',
};

function setup() {
  const { sql, db } = nodeSql();
  const store = createStore(sql);
  return { store, db, sql };
}

function userWithAgent(store: IDeskStore, email = 'o@x.com', suffix = '1') {
  store.issueCode(email, NET, `req${suffix}`, 'h', START, `address-${suffix}`);
  const redeemed = store.redeemCode(email, `req${suffix}`, 'h', `s${suffix}`, `u${suffix}`, START);
  if (redeemed.kind !== 'ok') throw new Error('no user');
  const created = store.createAgent(
    redeemed.userId,
    { ...fields, id: `a${suffix}`, slug: `slug${suffix}` },
    START,
  );
  if (created.kind !== 'ok') throw new Error('no agent');
  return { userId: redeemed.userId, agentId: created.agent.id };
}

let counter = 0;
function begin(
  store: IDeskStore,
  agentId: string,
  now: number,
  extra: { conversationId?: string; tryout?: boolean } = {},
) {
  counter += 1;
  return store.beginTurn({
    agentId,
    newConversationId: `c${counter}`,
    turnId: `t${counter}`,
    text: `message ${counter}`,
    tryout: extra.tryout ?? false,
    now,
    ...(extra.conversationId ? { conversationId: extra.conversationId } : {}),
  });
}

describe('sign-in codes', () => {
  it('allow one per minute and a few a day for each address', () => {
    const { store } = setup();
    expect(store.issueCode('a@x.com', NET, 'r1', 'h1', START)).toBe('ok');
    expect(store.issueCode('a@x.com', NET, 'r2', 'h2', START + CODE_RESEND_MS - 1)).toBe(
      'too_soon',
    );
    for (let i = 1; i < CODES_PER_DAY; i += 1)
      expect(store.issueCode('a@x.com', NET, `r${i + 2}`, 'h', START + i * CODE_RESEND_MS)).toBe(
        'ok',
      );
    expect(store.issueCode('a@x.com', NET, 'rx', 'x', START + 10 * CODE_RESEND_MS)).toBe(
      'daily_limit',
    );
    expect(store.issueCode('b@x.com', NET, 'ry', 'x', START)).toBe('ok');
    expect(store.issueCode('a@x.com', NET, 'rz', 'x', START + DAY)).toBe('ok');
  });

  it('are single use and expire after ten minutes', () => {
    const { store } = setup();
    store.issueCode('a@x.com', NET, 'req', 'good', START);
    expect(store.redeemCode('a@x.com', 'req', 'good', 's1', 'u1', START + 1_000).kind).toBe('ok');
    expect(store.redeemCode('a@x.com', 'req', 'good', 's2', 'u2', START + 2_000).kind).toBe(
      'expired',
    );
    store.issueCode('a@x.com', NET, 'again', 'good', START + CODE_RESEND_MS);
    expect(
      store.redeemCode(
        'a@x.com',
        'again',
        'good',
        's3',
        'u3',
        START + CODE_RESEND_MS + CODE_LIFETIME_MS,
      ).kind,
    ).toBe('expired');
  });

  it('die after five wrong tries even for the right code', () => {
    const { store } = setup();
    store.issueCode('a@x.com', NET, 'req', 'good', START);
    for (let i = 0; i < CODE_TRIES; i += 1)
      expect(store.redeemCode('a@x.com', 'req', 'bad', 's', 'u', START).kind).toBe('wrong');
    expect(store.redeemCode('a@x.com', 'req', 'good', 's', 'u', START).kind).toBe('expired');
  });

  it('are replaced by a new request of the same network, which starts with no wrong tries', () => {
    const { store } = setup();
    store.issueCode('a@x.com', NET, 'old', 'old-code', START);
    store.redeemCode('a@x.com', 'old', 'bad', 's', 'u', START);
    store.issueCode('a@x.com', NET, 'new', 'new-code', START + CODE_RESEND_MS);
    // The earlier code stays valid until the mail of the new one has gone out.
    store.confirmCode('new');
    expect(
      store.redeemCode('a@x.com', 'old', 'old-code', 's', 'u', START + CODE_RESEND_MS).kind,
    ).toBe('expired');
    expect(
      store.redeemCode('a@x.com', 'new', 'new-code', 's', 'u', START + CODE_RESEND_MS).kind,
    ).toBe('ok');
  });

  it('belong to one address', () => {
    const { store } = setup();
    store.issueCode('a@x.com', NET, 'req', 'good', START);
    expect(store.redeemCode('b@x.com', 'req', 'good', 's', 'u', START).kind).toBe('expired');
    expect(store.redeemCode('a@x.com', 'req', 'good', 's', 'u', START).kind).toBe('ok');
  });

  it('create the user once and sessions that expire after thirty days', () => {
    const { store, db } = setup();
    store.issueCode('a@x.com', NET, 'r1', 'h', START);
    const first = store.redeemCode('a@x.com', 'r1', 'h', 's1', 'u1', START);
    store.issueCode('a@x.com', NET, 'r2', 'h2', START + CODE_RESEND_MS);
    const second = store.redeemCode('a@x.com', 'r2', 'h2', 's2', 'u2', START + CODE_RESEND_MS);
    expect(first).toEqual({ kind: 'ok', userId: 'u1' });
    expect(second).toEqual({ kind: 'ok', userId: 'u1' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
    expect(store.getSession('s1', START + SESSION_LIFETIME_MS - 1)?.email).toBe('a@x.com');
    expect(store.getSession('s1', START + SESSION_LIFETIME_MS)).toBeUndefined();
    store.endSession('s2');
    expect(store.getSession('s2', START)).toBeUndefined();
  });
});

describe('agents and knowledge caps', () => {
  it('limits agents per owner and keeps slugs unique', () => {
    const { store } = setup();
    const { userId } = userWithAgent(store);
    for (let i = 2; i <= LIMITS.agentsPerOwner; i += 1)
      expect(
        store.createAgent(userId, { ...fields, id: `a${i}`, slug: `slug${i}` }, START).kind,
      ).toBe('ok');
    expect(store.createAgent(userId, { ...fields, id: 'z', slug: 'zzz' }, START).kind).toBe(
      'limit_reached',
    );
    store.deleteAgent(userId, 'a1');
    expect(store.createAgent(userId, { ...fields, id: 'y', slug: 'slug2' }, START).kind).toBe(
      'slug_taken',
    );
  });

  it('limits entries and total characters', () => {
    const { store } = setup();
    const { userId, agentId } = userWithAgent(store);
    for (let i = 0; i < LIMITS.knowledgeEntries; i += 1)
      expect(
        typeof store.addKnowledge(userId, agentId, { id: `k${i}`, title: 't', text: 'x' }, START),
      ).toBe('object');
    expect(store.addKnowledge(userId, agentId, { id: 'more', title: 't', text: 'x' }, START)).toBe(
      'limit_reached',
    );
    const other = userWithAgent(store, 'p@x.com', '2');
    for (let i = 0; i < 5; i += 1)
      store.addKnowledge(
        other.userId,
        other.agentId,
        { id: `big${i}`, title: 't', text: 'y'.repeat(60_000) },
        START,
      );
    expect(
      store.addKnowledge(other.userId, other.agentId, { id: 'over', title: 't', text: 'y' }, START),
    ).toBe('limit_reached');
    expect(
      store.updateKnowledge(
        other.userId,
        other.agentId,
        'big0',
        { title: 't', text: 'y'.repeat(60_001) },
        START,
      ),
    ).toBe('limit_reached');
    expect(
      typeof store.updateKnowledge(
        other.userId,
        other.agentId,
        'big0',
        { title: 't', text: 'short' },
        START,
      ),
    ).toBe('object');
  });

  it('counts characters, not UTF-16 units', () => {
    const { store } = setup();
    const { userId, agentId } = userWithAgent(store);
    const entry = store.addKnowledge(
      userId,
      agentId,
      { id: 'k', title: 't', text: '\u{1F600}'.repeat(10) },
      START,
    );
    expect(typeof entry === 'object' && entry.chars).toBe(10);
  });
});

describe('a turn', () => {
  it('counts the message and opens the turn in one step, one open turn per conversation', () => {
    const { store } = setup();
    const { agentId } = userWithAgent(store);
    const first = begin(store, agentId, START);
    if (first.kind !== 'ok') throw new Error('refused');
    expect(first.history).toEqual([]);
    expect(begin(store, agentId, START + 1, { conversationId: first.conversationId }).kind).toBe(
      'busy',
    );
    expect(store.getAgent('u1', agentId, START)?.messagesToday).toBe(1);
    store.completeTurn('t1', 'reply', START + 2);
    const second = begin(store, agentId, START + 3, { conversationId: first.conversationId });
    expect(second.kind === 'ok' && second.history).toEqual([
      { text: 'message 1', reply: 'reply', events: [] },
    ]);
  });

  it('gives up on a turn nobody has touched for a while', () => {
    const { store } = setup();
    const { agentId } = userWithAgent(store);
    const first = begin(store, agentId, START);
    if (first.kind !== 'ok') throw new Error('refused');
    const staleId = `t${counter}`;
    const later = begin(store, agentId, START + STALE_TURN_MS + 1, {
      conversationId: first.conversationId,
    });
    expect(later.kind).toBe('ok');
    expect(store.getTurn(staleId)).toMatchObject({ status: 'failed', error: 'unavailable' });
  });

  it('keeps the last exchanges only', () => {
    const { store } = setup();
    const { agentId } = userWithAgent(store);
    let conversationId: string | undefined;
    for (let i = 0; i < HISTORY_TURNS + 5; i += 1) {
      const turn = begin(store, agentId, START + i, conversationId ? { conversationId } : {});
      if (turn.kind !== 'ok') throw new Error(`refused ${i}`);
      conversationId = turn.conversationId;
      store.completeTurn(`t${counter}`, `reply ${i}`, START + i);
    }
    const next = begin(store, agentId, START + 100, { conversationId: conversationId as string });
    if (next.kind !== 'ok') throw new Error('refused');
    expect(next.history).toHaveLength(HISTORY_TURNS);
    expect(next.history[HISTORY_TURNS - 1]?.reply).toBe(`reply ${HISTORY_TURNS + 4}`);
  });

  it('refuses a conversation that is not the agent’s or differs in kind', () => {
    const { store } = setup();
    const a = userWithAgent(store);
    const b = userWithAgent(store, 'p@x.com', '2');
    const turn = begin(store, a.agentId, START);
    if (turn.kind !== 'ok') throw new Error('refused');
    expect(begin(store, b.agentId, START, { conversationId: turn.conversationId }).kind).toBe(
      'not_found',
    );
    store.completeTurn(`t${counter}`, 'r', START);
    expect(
      begin(store, a.agentId, START, { conversationId: turn.conversationId, tryout: true }).kind,
    ).toBe('not_found');
  });

  it('stops a conversation at its length and an agent at its day', () => {
    const { store } = setup();
    const { agentId } = userWithAgent(store);
    let conversationId: string | undefined;
    for (let i = 0; i < LIMITS.conversationMessages; i += 1) {
      const turn = begin(store, agentId, START, conversationId ? { conversationId } : {});
      if (turn.kind !== 'ok') throw new Error(`refused ${i}`);
      conversationId = turn.conversationId;
      store.completeTurn(`t${counter}`, 'r', START);
    }
    expect(begin(store, agentId, START, { conversationId: conversationId as string }).kind).toBe(
      'conversation_full',
    );
    let refused = '';
    for (let i = LIMITS.conversationMessages; i < LIMITS.agentMessagesPerDay + 1; i += 1) {
      const turn = begin(store, agentId, START);
      if (turn.kind !== 'ok') refused = turn.kind;
    }
    expect(refused).toBe('agent_daily_limit');
    expect(begin(store, agentId, START + DAY).kind).toBe('ok');
  });

  it('refunds a message whose run never started', () => {
    const { store } = setup();
    const { agentId } = userWithAgent(store);
    begin(store, agentId, START);
    store.failTurn(`t${counter}`, 'busy', START, true);
    expect(store.getAgent('u1', agentId, START)?.messagesToday).toBe(0);
    expect(store.getTurn(`t${counter}`)?.error).toBe('busy');
  });

  it('counts an owner’s messages across agents and survives deleting an agent', () => {
    const { store, db } = setup();
    const { userId } = userWithAgent(store);
    store.createAgent(userId, { ...fields, id: 'a2', slug: 'slug2' }, START);
    store.createAgent(userId, { ...fields, id: 'a3', slug: 'slug3' }, START);
    const agents = ['a1', 'a2', 'a3'];
    let refusedAt = -1;
    for (let i = 0; i < LIMITS.ownerMessagesPerDay + 1; i += 1) {
      const agent = agents[i % 3] as string;
      // Spread over the agents so none reaches its own cap first.
      if (begin(store, agent, START).kind !== 'ok' && refusedAt < 0) refusedAt = i;
    }
    expect(refusedAt).toBe(LIMITS.ownerMessagesPerDay);
    store.deleteAgent(userId, 'a1');
    store.createAgent(userId, { ...fields, id: 'a4', slug: 'slug4' }, START);
    expect(begin(store, 'a4', START).kind).toBe('owner_daily_limit');
    expect(begin(store, 'a4', START + DAY).kind).toBe('ok');
    store.deleteAccount(userId);
    expect(db.prepare('SELECT COUNT(*) AS n FROM owner_daily').get()).toEqual({ n: 0 });
  });
});

describe('a message for the owner', () => {
  function confirmed(store: IDeskStore, agentId: string) {
    const turn = begin(store, agentId, START);
    if (turn.kind !== 'ok') throw new Error('refused');
    const id = `t${counter}`;
    store.setConfirm(
      id,
      { callId: 'call1', name: 'Jo', contact: 'jo@x.com', note: 'Hi' },
      [],
      START,
    );
    return { id, conversationId: turn.conversationId };
  }
  const approve = {
    callId: 'call1',
    approve: true,
    name: 'Jo',
    contact: 'jo@x.com',
    note: 'Edited',
  };

  it('is stored once however many decide', () => {
    const { store, db } = setup();
    const { agentId } = userWithAgent(store);
    const { id } = confirmed(store, agentId);
    const first = store.claimDecision(id, approve, 'm1', START);
    const second = store.claimDecision(id, approve, 'm2', START);
    expect(first).toMatchObject({ kind: 'claimed', notify: true });
    expect(second.kind).toBe('taken');
    expect(db.prepare('SELECT COUNT(*) AS n FROM left_messages').get()).toEqual({ n: 1 });
    expect(store.getTurn(id)).toMatchObject({ status: 'working' });
  });

  it('lets the first decision win over a later opposite one', () => {
    const { store, db } = setup();
    const { agentId } = userWithAgent(store);
    const { id } = confirmed(store, agentId);
    store.claimDecision(id, { ...approve, approve: false }, 'm1', START);
    const later = store.claimDecision(id, approve, 'm2', START);
    expect(later).toMatchObject({ kind: 'taken', decision: { approve: false } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM left_messages').get()).toEqual({ n: 0 });
  });

  it('is refused when the turn is not waiting', () => {
    const { store } = setup();
    const { agentId } = userWithAgent(store);
    begin(store, agentId, START);
    expect(store.claimDecision(`t${counter}`, approve, 'm', START).kind).toBe('not_waiting');
    expect(store.claimDecision('missing', approve, 'm', START).kind).toBe('not_waiting');
  });

  it('is announced to the owner at most as often as a day allows, and still stored', () => {
    const { store, db } = setup();
    const { agentId } = userWithAgent(store);
    let notified = 0;
    for (let i = 0; i < OWNER_NOTICES_PER_DAY + 3; i += 1) {
      const { id } = confirmed(store, agentId);
      const claim = store.claimDecision(id, approve, `m${i}`, START);
      if (claim.kind === 'claimed' && claim.notify) notified += 1;
    }
    expect(notified).toBe(OWNER_NOTICES_PER_DAY);
    expect(db.prepare('SELECT COUNT(*) AS n FROM left_messages').get()).toEqual({
      n: OWNER_NOTICES_PER_DAY + 3,
    });
  });
});

describe('retention', () => {
  it('deletes conversations and turns after 90 days but keeps left messages', () => {
    const { store, db } = setup();
    const { userId, agentId } = userWithAgent(store);
    const old = begin(store, agentId, START);
    if (old.kind !== 'ok') throw new Error('refused');
    const oldTurn = `t${counter}`;
    store.setConfirm(oldTurn, { callId: 'c', name: '', contact: 'x', note: 'n' }, [], START);
    store.claimDecision(
      oldTurn,
      { callId: 'c', approve: true, name: '', contact: 'x', note: 'n' },
      'm1',
      START,
    );
    store.completeTurn(oldTurn, 'r', START);
    const fresh = begin(store, agentId, START + RETENTION_MS - 1000);
    if (fresh.kind !== 'ok') throw new Error('refused');
    store.sweep(START + RETENTION_MS + 1000);
    expect(store.getConversation(userId, agentId, old.conversationId, START)).toBeUndefined();
    expect(store.getTurn(oldTurn)).toBeUndefined();
    expect(store.getConversation(userId, agentId, fresh.conversationId, START)).toBeDefined();
    const left = store.listMessages(userId, agentId, undefined, START)?.messages;
    expect(left).toHaveLength(1);
    expect(left?.[0]?.conversationId).toBe(old.conversationId);
  });

  it('deletes spent codes, expired sessions and old counters', () => {
    const { store, db } = setup();
    const { agentId } = userWithAgent(store);
    begin(store, agentId, START);
    store.issueCode('late@x.com', NET, 'late', 'h', START);
    const later = START + 31 * DAY;
    store.sweep(later);
    expect(db.prepare('SELECT COUNT(*) AS n FROM codes').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM code_days').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM daily').get()).toEqual({ n: 0 });
    expect(dayOf(later)).toBe('2027-01-19');
  });
});

describe('deleting an account', () => {
  it('leaves no row of the user in any table', () => {
    const { store, db } = setup();
    const { userId, agentId } = userWithAgent(store);
    store.addKnowledge(userId, agentId, { id: 'k', title: 't', text: 'x' }, START);
    const turn = begin(store, agentId, START);
    if (turn.kind !== 'ok') throw new Error('refused');
    const id = `t${counter}`;
    store.setConfirm(id, { callId: 'c', name: '', contact: 'x', note: 'n' }, [], START);
    store.claimDecision(
      id,
      { callId: 'c', approve: true, name: '', contact: 'x', note: 'n' },
      'm',
      START,
    );
    store.setPublished(userId, agentId, true, START);
    store.addReport('slug1', 'other', 'detail', 'report1', START);
    const keep = userWithAgent(store, 'keep@x.com', '2');
    store.deleteAccount(userId);
    // A report keeps the agent as it was, for the operator, for a year.
    expect(db.prepare('SELECT agent_name FROM reports').all()).toHaveLength(1);
    for (const table of TABLES.filter((name) => !['reports', 'gone_agents'].includes(name))) {
      const rows = db.prepare(`SELECT * FROM ${table}`).all();
      expect(JSON.stringify(rows), table).not.toContain('o@x.com');
      expect(JSON.stringify(rows), table).not.toContain(`"${agentId}"`);
      expect(JSON.stringify(rows), table).not.toContain(`"${userId}"`);
    }
    expect(store.getAgent(keep.userId, keep.agentId, START)).toBeDefined();
    expect(store.getSession('s1', START)).toBeUndefined();
  });
});
