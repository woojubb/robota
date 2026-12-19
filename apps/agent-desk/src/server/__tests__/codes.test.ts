import { describe, expect, it } from 'vitest';

import {
  CODES_PER_ADDRESS_DAY,
  CODES_PER_DAY,
  CODE_LIFETIME_MS,
  CODE_RESEND_MS,
  CODE_TRIES,
} from '@robota-sdk/service-kit';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { TABLES, createStore } from '../store';
import { START, harness, type IHarness } from './helpers';

const DAY = 86_400_000;
const MAIL = 'owner@x.com';

function setup() {
  const { sql, db } = nodeSql();
  return { store: createStore(sql), db };
}
let n = 0;
const open = (
  store: ReturnType<typeof createStore>,
  request: string,
  hash: string,
  now = START,
  email = MAIL,
) => {
  n += 1;
  return store.redeemCode(email, request, hash, `session${n}`, `user${n}`, now);
};

describe('codes kept per request', () => {
  it('limit the interval and the day for each address and network', () => {
    const { store } = setup();
    expect(store.issueCode(MAIL, 'a', 'r1', 'h1', START)).toBe('ok');
    expect(store.issueCode(MAIL, 'a', 'r2', 'h2', START + CODE_RESEND_MS - 1)).toBe('too_soon');
    expect(store.issueCode(MAIL, 'b', 'r3', 'h3', START)).toBe('ok');
    for (let i = 1; i < CODES_PER_DAY; i += 1)
      expect(store.issueCode(MAIL, 'a', `q${i}`, 'h', START + i * CODE_RESEND_MS)).toBe('ok');
    expect(store.issueCode(MAIL, 'a', 'x', 'h', START + 9 * CODE_RESEND_MS)).toBe('daily_limit');
    expect(store.issueCode(MAIL, 'a', 'y', 'h', START + DAY)).toBe('ok');
  });

  it('limit an address over all networks together', () => {
    const { store } = setup();
    let issued = 0;
    for (let net = 0; issued < CODES_PER_ADDRESS_DAY; net += 1)
      for (let i = 0; i < CODES_PER_DAY && issued < CODES_PER_ADDRESS_DAY; i += 1) {
        expect(
          store.issueCode(MAIL, `net${net}`, `r${issued}`, 'h', START + i * CODE_RESEND_MS),
        ).toBe('ok');
        issued += 1;
      }
    expect(store.issueCode(MAIL, 'fresh', 'rz', 'h', START + 10 * CODE_RESEND_MS)).toBe(
      'daily_limit',
    );
    expect(store.issueCode('other@x.com', 'fresh', 'ro', 'h', START)).toBe('ok');
  });

  it('are replaced only by a new request of the same network', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-req', 'owner-code', START);
    store.issueCode(MAIL, 'stranger', 'first', 'c1', START);
    store.issueCode(MAIL, 'stranger', 'second', 'c2', START + CODE_RESEND_MS);
    // Until a mail has gone out, the earlier code of the network stays valid.
    expect(open(store, 'first', 'wrong', START + CODE_RESEND_MS).kind).toBe('wrong');
    store.issueCode(MAIL, 'stranger', 'third', 'c3', START + 2 * CODE_RESEND_MS);
    store.confirmCode('third');
    expect(open(store, 'first', 'wrong', START + 2 * CODE_RESEND_MS).kind).toBe('expired');
    expect(open(store, 'owner-req', 'owner-code', START + 2 * CODE_RESEND_MS).kind).toBe('ok');
  });

  it('are guessed at only through their own request: the networks of a whole day cannot reach each other', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-req', 'owner-code', START);
    for (let net = 0; net < 19; net += 1)
      store.issueCode(MAIL, `net${net}`, `req${net}`, `code${net}`, START);
    // Every network may try the owner's code on its own request: it is only ever compared with its own.
    for (let net = 0; net < 19; net += 1)
      expect(open(store, `req${net}`, 'owner-code').kind, String(net)).toBe('wrong');
    // The owner's own request never saw those tries.
    expect(open(store, 'owner-req', 'owner-code').kind).toBe('ok');
  });

  it('are not spent or damaged by any number of wrong guesses at other requests', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-req', 'owner-code', START);
    store.issueCode(MAIL, 'stranger', 'stranger-req', 'stranger-code', START);
    for (let i = 0; i < 40; i += 1) open(store, 'stranger-req', 'guess');
    for (let i = 0; i < 40; i += 1) open(store, 'invented-request', 'guess');
    expect(open(store, 'owner-req', 'owner-code').kind).toBe('ok');
  });

  it('let another network finish the sign-in with the right request', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'phone-network', 'req', 'code', START);
    // The redeeming side names no network at all: the request is what counts.
    expect(open(store, 'req', 'code').kind).toBe('ok');
  });

  it('end after five wrong tries, even for the right code, and only that request', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'a', 'req-a', 'code-a', START);
    store.issueCode(MAIL, 'b', 'req-b', 'code-b', START);
    for (let i = 0; i < CODE_TRIES; i += 1)
      expect(open(store, 'req-a', 'guess').kind).toBe('wrong');
    expect(open(store, 'req-a', 'code-a').kind).toBe('expired');
    expect(open(store, 'req-b', 'code-b').kind).toBe('ok');
  });

  it('are spent together when one signs in', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'owner', 'owner-req', 'owner-code', START);
    store.issueCode(MAIL, 'stranger', 'stranger-req', 'stranger-code', START);
    expect(open(store, 'stranger-req', 'stranger-code').kind).toBe('ok');
    expect(open(store, 'owner-req', 'owner-code').kind).toBe('expired');
    expect(open(store, 'stranger-req', 'stranger-code').kind).toBe('expired');
  });

  it('answer expired for a request that is unknown, another address’s, spent or old', () => {
    const { store } = setup();
    store.issueCode(MAIL, 'a', 'req', 'code', START);
    expect(open(store, 'nobody-asked', 'code').kind).toBe('expired');
    expect(open(store, 'req', 'code', START, 'other@x.com').kind).toBe('expired');
    expect(open(store, 'req', 'code', START + CODE_LIFETIME_MS).kind).toBe('expired');
    expect(open(store, 'req', 'wrong-code', START).kind).toBe('wrong');
  });

  it('go after two days, and with the account', () => {
    const { store, db } = setup();
    store.issueCode(MAIL, 'a', 'req', 'code', START);
    const rows = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(rows('code_days')).toBe(3);
    store.sweep(START + DAY + 1);
    expect(rows('code_days')).toBe(3);
    store.sweep(START + 3 * DAY);
    expect(rows('code_days')).toBe(0);
    expect(rows('codes')).toBe(0);
    store.issueCode(MAIL, 'a', 'req2', 'code', START + 3 * DAY, 'address-digest');
    const user = open(store, 'req2', 'code', START + 3 * DAY);
    if (user.kind !== 'ok') throw new Error('no user');
    store.issueCode(MAIL, 'b', 'req3', 'code', START + 3 * DAY, 'address-digest');
    store.deleteAccount(user.userId);
    // The codes go with the account; what is counted under the digest of the address stays for its day.
    expect(rows('codes')).toBe(0);
    expect(rows('code_days')).toBe(5);
    expect(TABLES).not.toContain('guess_days');
  });
});

describe('the API: requests', () => {
  const owner = { 'cf-connecting-ip': '198.51.100.7' };
  const stranger = { 'cf-connecting-ip': '203.0.113.9' };
  const codeOf = (h: IHarness) =>
    /\b(\d{6})\b/u.exec(h.mails[h.mails.length - 1]?.subject ?? '')?.[1] ?? '';
  const ask = (h: IHarness, email: string, headers: Record<string, string>) =>
    h.call('POST', '/api/session/code', { body: { email, locale: 'en' }, headers });
  const redeem = (h: IHarness, body: Record<string, unknown>, headers: Record<string, string>) =>
    h.call('POST', '/api/session', { body, headers });

  it('answers every request with a fresh id, whether or not a mail goes out', async () => {
    const h = harness();
    const first = await ask(h, MAIL, owner);
    const tooSoon = await ask(h, MAIL, owner);
    const other = await ask(h, 'other@x.com', stranger);
    expect(h.mails).toHaveLength(2);
    for (const r of [first, tooSoon, other]) {
      expect(r.status).toBe(202);
      expect(Object.keys(r.body)).toEqual(['requestId']);
      expect(r.body.requestId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    }
    expect(new Set([first, tooSoon, other].map((r) => r.body.requestId)).size).toBe(3);
  });

  it('treats a request that got no mail like one with an expired code, in the same shape', async () => {
    const h = harness();
    await ask(h, MAIL, owner);
    const refused = await ask(h, MAIL, owner);
    expect(h.mails).toHaveLength(1);
    const code = codeOf(h);
    const viaRefused = await redeem(
      h,
      { email: MAIL, code, requestId: refused.body.requestId },
      owner,
    );
    h.clock.now += CODE_LIFETIME_MS + 1;
    const first = await h.call('POST', '/api/session', {
      body: { email: MAIL, code, requestId: 'a-request-that-is-gone-0' },
    });
    expect(viaRefused.status).toBe(401);
    expect(viaRefused.body).toEqual(first.body);
    expect(viaRefused.body.error.code).toBe('code_expired');
  });

  it('needs the address, the code and the request together', async () => {
    const h = harness();
    const asked = await ask(h, MAIL, owner);
    const code = codeOf(h);
    const body = { email: MAIL, code, requestId: asked.body.requestId };
    expect((await redeem(h, { ...body, email: 'other@x.com' }, owner)).body.error.code).toBe(
      'code_expired',
    );
    expect((await redeem(h, { ...body, requestId: 'x'.repeat(22) }, owner)).body.error.code).toBe(
      'code_expired',
    );
    expect((await redeem(h, { email: MAIL, code, requestId: undefined }, owner)).status).toBe(400);
    expect((await redeem(h, { ...body, requestId: 7 }, owner)).status).toBe(400);
    expect((await redeem(h, body, owner)).status).toBe(200);
  });

  it('lets a stranger’s requests and guesses leave the owner able to sign in', async () => {
    const h = harness();
    const mine = await ask(h, MAIL, owner);
    const ownersCode = codeOf(h);
    const strangers: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      h.clock.now = START + (i + 1) * 61_000;
      strangers.push((await ask(h, MAIL, stranger)).body.requestId);
    }
    const wrong = ownersCode === '000000' ? '111111' : '000000';
    for (const requestId of strangers)
      for (let i = 0; i < 6; i += 1)
        await redeem(h, { email: MAIL, code: wrong, requestId }, stranger);
    for (let i = 0; i < 30; i += 1)
      await redeem(
        h,
        { email: MAIL, code: wrong, requestId: `invented-${i}`.padEnd(22, '0') },
        stranger,
      );
    const opened = await redeem(
      h,
      { email: MAIL, code: ownersCode, requestId: mine.body.requestId },
      owner,
    );
    expect(opened.status).toBe(200);
  });

  it('lets another network finish with the right request id', async () => {
    const h = harness();
    const asked = await ask(h, MAIL, owner);
    const opened = await redeem(
      h,
      { email: MAIL, code: codeOf(h), requestId: asked.body.requestId },
      stranger,
    );
    expect(opened.status).toBe(200);
  });

  it('keeps the network and the request out of storage, as digests', async () => {
    const h = harness();
    const asked = await ask(h, MAIL, stranger);
    const rows = JSON.stringify(h.db.prepare('SELECT * FROM codes').all());
    expect(rows).not.toContain('203.0.113.9');
    expect(rows).not.toContain(asked.body.requestId);
    expect(rows).not.toContain(codeOf(h));
  });
});
