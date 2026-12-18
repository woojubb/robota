import { describe, expect, it } from 'vitest';

import {
  CODES_PER_ADDRESS_DAY,
  CODES_PER_DAY,
  CODE_RESEND_MS,
  GUESSES_PER_ADDRESS_DAY,
  GUESSES_PER_NETWORK_DAY,
  createStore,
} from '../store';
import { START, harness, nodeSql, type IHarness } from './helpers';

const DAY = 86_400_000;
const MAIL = 'owner@x.com';

function setup() {
  const { sql, db } = nodeSql();
  return { store: createStore(sql), db };
}
let n = 0;
const open = (store: ReturnType<typeof createStore>, net: string, hash: string, now = START) => {
  n += 1;
  return store.redeemCode(MAIL, net, hash, `session${n}`, `user${n}`, now);
};

describe('codes kept per network', () => {
  it('limit the interval and the day for each address and network', () => {
    const { store } = setup();
    expect(store.issueCode(MAIL, 'a', 'h1', START)).toBe('ok');
    expect(store.issueCode(MAIL, 'a', 'h2', START + CODE_RESEND_MS - 1)).toBe('too_soon');
    expect(store.issueCode(MAIL, 'b', 'h3', START)).toBe('ok');
    for (let i = 1; i < CODES_PER_DAY; i += 1)
      expect(store.issueCode(MAIL, 'a', `h${i}`, START + i * CODE_RESEND_MS)).toBe('ok');
    expect(store.issueCode(MAIL, 'a', 'x', START + 9 * CODE_RESEND_MS)).toBe('daily_limit');
    expect(store.issueCode(MAIL, 'a', 'x', START + DAY)).toBe('ok');
  });

  it('limit an address over all networks together', () => {
    const { store } = setup();
    let issued = 0;
    for (let net = 0; issued < CODES_PER_ADDRESS_DAY; net += 1)
      for (let i = 0; i < CODES_PER_DAY && issued < CODES_PER_ADDRESS_DAY; i += 1) {
        expect(store.issueCode(MAIL, `net${net}`, 'h', START + i * CODE_RESEND_MS)).toBe('ok');
        issued += 1;
      }
    expect(store.issueCode(MAIL, 'fresh', 'h', START + 10 * CODE_RESEND_MS)).toBe('daily_limit');
    expect(store.issueCode('other@x.com', 'fresh', 'h', START)).toBe('ok');
  });

  it('are replaced only by the same network’s own request', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-code', START);
    store.issueCode(MAIL, 'stranger', 'first', START);
    store.issueCode(MAIL, 'stranger', 'second', START + CODE_RESEND_MS);
    expect(open(store, 'stranger', 'first', START + CODE_RESEND_MS).kind).toBe('wrong');
    expect(open(store, 'owner', 'owner-code', START + CODE_RESEND_MS).kind).toBe('ok');
  });

  it('are all spent when a right one signs in, whichever network it came from', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-code', START);
    store.issueCode(MAIL, 'stranger', 'stranger-code', START);
    expect(open(store, 'stranger', 'owner-code').kind).toBe('ok');
    expect(open(store, 'owner', 'owner-code').kind).toBe('expired');
    expect(open(store, 'stranger', 'stranger-code').kind).toBe('expired');
  });

  it('end the guessing network’s own code after five wrong tries and keep the others', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-code', START);
    store.issueCode(MAIL, 'stranger', 'stranger-code', START);
    for (let i = 0; i < 5; i += 1) expect(open(store, 'stranger', 'guess').kind).toBe('wrong');
    expect(open(store, 'stranger', 'stranger-code').kind).toBe('wrong');
    expect(open(store, 'owner', 'owner-code').kind).toBe('ok');
  });

  it('answer expired once a network has guessed wrongly as often as it may in a day', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-code', START);
    for (let i = 0; i < GUESSES_PER_NETWORK_DAY; i += 1)
      expect(open(store, 'stranger', 'guess').kind, String(i)).toBe('wrong');
    expect(open(store, 'stranger', 'owner-code').kind).toBe('expired');
    expect(open(store, 'owner', 'owner-code', START + 1_000).kind).toBe('ok');
  });

  it('answer expired for everyone once all networks together guessed too often', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-code', START);
    for (let net = 0; net < GUESSES_PER_ADDRESS_DAY / GUESSES_PER_NETWORK_DAY; net += 1)
      for (let i = 0; i < GUESSES_PER_NETWORK_DAY; i += 1) open(store, `guesser${net}`, 'guess');
    expect(open(store, 'owner', 'owner-code').kind).toBe('expired');
    expect(open(store, 'owner', 'owner-code', START + DAY).kind).toBe('expired');
  });

  it('are counted per address, so another address is not affected', () => {
    const { store } = setup();
    store.issueCode('b@x.com', 'a', 'code', START);
    for (let i = 0; i < GUESSES_PER_NETWORK_DAY; i += 1) open(store, 'a', 'guess');
    expect(store.redeemCode('b@x.com', 'a', 'code', 's', 'u', START).kind).toBe('ok');
  });

  it('go after two days, and with the account', () => {
    const { store, db } = setup();
    store.issueCode(MAIL, 'a', 'code', START);
    open(store, 'a', 'wrong');
    const rows = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(rows('code_days')).toBe(2);
    expect(rows('guess_days')).toBe(2);
    store.sweep(START + DAY + 1);
    expect(rows('code_days')).toBe(2);
    expect(rows('guess_days')).toBe(2);
    store.sweep(START + 3 * DAY);
    expect(rows('code_days')).toBe(0);
    expect(rows('guess_days')).toBe(0);
    expect(rows('codes')).toBe(0);
    store.issueCode(MAIL, 'a', 'code', START + 3 * DAY);
    const user = open(store, 'a', 'code', START + 3 * DAY);
    if (user.kind !== 'ok') throw new Error('no user');
    open(store, 'a', 'wrong', START + 3 * DAY);
    store.deleteAccount(user.userId);
    for (const table of ['codes', 'code_days', 'guess_days']) expect(rows(table), table).toBe(0);
  });
});

describe('a stranger asking for codes and guessing', () => {
  const owner = { 'cf-connecting-ip': '198.51.100.7' };
  const stranger = { 'cf-connecting-ip': '203.0.113.9' };
  const codeOf = (h: IHarness) =>
    /\b(\d{6})\b/u.exec(h.mails[h.mails.length - 1]?.subject ?? '')?.[1];

  it('leaves the owner able to sign in', async () => {
    const h = harness();
    const request = (headers: Record<string, string>) =>
      h.call('POST', '/api/session/code', { body: { email: MAIL, locale: 'en' }, headers });
    for (let i = 0; i < 5; i += 1) {
      h.clock.now = START + i * 61_000;
      expect((await request(stranger)).status).toBe(202);
    }
    expect(h.mails).toHaveLength(5);
    const wrong = codeOf(h) === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      const r = await h.call('POST', '/api/session', {
        body: { email: MAIL, code: wrong },
        headers: stranger,
      });
      expect(r.body.error.code).toBe('code_wrong');
    }
    h.clock.now += 61_000;
    expect((await request(owner)).status).toBe(202);
    expect(h.mails).toHaveLength(6);
    const opened = await h.call('POST', '/api/session', {
      body: { email: MAIL, code: codeOf(h) },
      headers: owner,
    });
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({ user: { email: MAIL } });
  });

  it('keeps the network out of storage, as a digest', async () => {
    const h = harness();
    await h.call('POST', '/api/session/code', {
      body: { email: MAIL, locale: 'en' },
      headers: stranger,
    });
    const rows = JSON.stringify(h.db.prepare('SELECT * FROM codes').all());
    expect(rows).not.toContain('203.0.113.9');
    expect((h.db.prepare('SELECT net FROM codes').get() as { net: string }).net).toMatch(
      /^[0-9a-f]{64}$/u,
    );
  });
});
