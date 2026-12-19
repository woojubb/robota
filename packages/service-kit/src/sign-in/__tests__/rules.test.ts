import { describe, expect, it } from 'vitest';

import { numberOf, textOf, type ISql } from '../../sql.js';
import { nodeSql } from '../../testing/node/index.js';
import type { ISessionLife } from '../cookies.js';
import { CODE_LIFETIME_MS, CODE_RESEND_MS } from '../code.js';
import {
  CODES_PER_NETWORK_DAY,
  SIGN_IN_SCHEMA,
  createSignInRules,
  type ISignInAccounts,
} from '../rules.js';

const START = Date.UTC(2026, 11, 19, 12);
const DAY = 86_400_000;
const MAIL = 'jo@x.com';

/** A service whose accounts look nothing like another's: people by mailbox, ready once they were set up. */
function people(sql: ISql) {
  sql.run(
    'CREATE TABLE people (mailbox TEXT PRIMARY KEY, handle TEXT NOT NULL, mark TEXT NOT NULL, ready INTEGER NOT NULL)',
  );
  const row = (email: string) => sql.all('SELECT * FROM people WHERE mailbox = ?', email)[0];
  const refusals: string[] = [];
  const accounts: ISignInAccounts = {
    find: (email) => {
      const person = row(email);
      return person && textOf(person, 'handle');
    },
    admit({ email, newId, address }) {
      sql.run('INSERT OR IGNORE INTO people VALUES (?, ?, ?, 0)', email, newId, address);
      if (refusals.includes(email)) throw new Error('not now');
      const person = row(email) ?? {};
      return { userId: textOf(person, 'handle'), isNew: numberOf(person, 'ready') === 0 };
    },
  };
  return {
    accounts,
    refusals,
    setUp: (email: string) => sql.run('UPDATE people SET ready = 1 WHERE mailbox = ?', email),
  };
}

function setup(session: ISessionLife = { lifetimeMs: 90 * DAY, renewed: true }) {
  const { sql: plain } = nodeSql();
  const writes: string[] = [];
  const sql: ISql = {
    ...plain,
    run: (statement, ...params) => {
      writes.push(statement);
      plain.run(statement, ...params);
    },
  };
  const { accounts, refusals, setUp } = people(sql);
  for (const statement of SIGN_IN_SCHEMA) sql.run(statement);
  const rules = createSignInRules(sql, accounts, session);
  let last = 0;
  /** Asks for a code and redeems it, as a page does. */
  const signIn = (email = MAIL, now = START) => {
    last += 1;
    const request = `request${last}`;
    expect(rules.issueCode(email, `net${last}`, request, 'hash', now, `mark:${email}`, true)).toBe(
      'ok',
    );
    const id = `person${last}`;
    return rules.redeemCode(email, request, 'hash', `session${last}`, id, now, `mark:${email}`);
  };
  return { rules, sql, writes, refusals, setUp, signIn };
}

describe('signing in to accounts the service keeps itself', () => {
  it('opens a session for the account it is told, and passes on whether that is new', () => {
    const { rules, signIn, setUp } = setup();
    expect(signIn()).toEqual({ kind: 'ok', userId: 'person1', isNew: true });
    // The service has not set the person up yet, so they are still new to it.
    expect(signIn()).toEqual({ kind: 'ok', userId: 'person1', isNew: true });
    setUp(MAIL);
    expect(signIn()).toEqual({ kind: 'ok', userId: 'person1', isNew: false });
    expect(rules.sessionAccount('session3', START)).toBe('person1');
    expect(rules.sessionAccount('unknown', START)).toBeUndefined();
  });

  it('does all of it or nothing: an account that cannot be had opens no session and costs no code', () => {
    const { rules, sql, refusals } = setup();
    rules.issueCode(MAIL, 'net', 'request', 'hash', START, 'mark', true);
    refusals.push(MAIL);
    const redeem = () =>
      rules.redeemCode(MAIL, 'request', 'hash', 'session', 'person', START, 'mark');
    expect(redeem).toThrow('not now');
    expect(sql.all('SELECT * FROM people')).toEqual([]);
    expect(rules.sessionAccount('session', START)).toBeUndefined();
    refusals.length = 0;
    expect(redeem()).toMatchObject({ kind: 'ok', userId: 'person' });
  });

  it('gives only an account a code while nobody new may sign up', () => {
    const { rules, signIn } = setup();
    signIn();
    const ask = (email: string) =>
      rules.issueCode(email, 'net', `r-${email}`, 'hash', START, `mark:${email}`, false);
    expect(ask('new@x.com')).toBe('closed');
    expect(ask(MAIL)).toBe('ok');
  });

  it('bounds the codes of one network over all addresses', () => {
    const { rules } = setup();
    const ask = (n: number) =>
      rules.issueCode(`p${n}@x.com`, 'net', `r${n}`, 'hash', START, `mark${n}`, true);
    for (let n = 0; n < CODES_PER_NETWORK_DAY; n += 1) expect(ask(n)).toBe('ok');
    expect(ask(CODES_PER_NETWORK_DAY)).toBe('network_limit');
  });
});

describe('how long a session lasts', () => {
  const uses = (writes: string[]) => writes.filter((sql) => sql.startsWith('UPDATE sessions'));

  it('is what the service says, however often it is used', () => {
    const { rules, signIn, writes } = setup({ lifetimeMs: 30 * DAY, renewed: false });
    signIn();
    for (let day = 0; day < 30; day += 1)
      expect(rules.sessionAccount('session1', START + day * DAY)).toBe('person1');
    expect(rules.sessionAccount('session1', START + 30 * DAY)).toBeUndefined();
    expect(uses(writes)).toEqual([]);
  });

  it('starts again with each use where the service says so, written at most once a day', () => {
    const { rules, signIn, writes } = setup({ lifetimeMs: 90 * DAY, renewed: true });
    signIn();
    for (let hour = 0; hour < 48; hour += 1) rules.sessionAccount('session1', START + hour * 3.6e6);
    expect(uses(writes)).toHaveLength(1);
    expect(rules.sessionAccount('session1', START + 90 * DAY)).toBe('person1');
    expect(rules.sessionAccount('session1', START + 179 * DAY)).toBe('person1');
    // Unused for its whole lifetime, it ends.
    expect(rules.sessionAccount('session1', START + 269 * DAY)).toBeUndefined();
  });
});

describe('what ends', () => {
  it('names the sessions of an account that were ended, and only those', () => {
    const { rules, signIn } = setup();
    signIn();
    signIn();
    signIn('other@x.com');
    expect(rules.endSessionsOf('person1').sort()).toEqual(['session1', 'session2']);
    expect(rules.endSessionsOf('person1')).toEqual([]);
    expect(rules.sessionAccount('session1', START)).toBeUndefined();
    expect(rules.sessionAccount('session3', START)).toBe('person3');
  });

  it('forgets an account but not what was asked for its address in the day', () => {
    const { rules, sql, signIn } = setup();
    signIn();
    expect(rules.forgetAccount('person1', MAIL)).toEqual(['session1']);
    expect(sql.all('SELECT * FROM codes')).toEqual([]);
    const counts = sql.all('SELECT count FROM code_days WHERE address = ?', `mark:${MAIL}`);
    expect(counts.map((row) => row.count)).toEqual([1, 1]);
  });

  it('names the sessions past their time, and keeps the counts only as long as their day matters', () => {
    const { rules, sql, signIn } = setup({ lifetimeMs: 30 * DAY, renewed: false });
    signIn();
    signIn('other@x.com', START + CODE_RESEND_MS);
    expect(rules.sweep(START + CODE_LIFETIME_MS + 1)).toEqual([]);
    expect(sql.all('SELECT email FROM codes')).toMatchObject([{ email: 'other@x.com' }]);
    expect(sql.all('SELECT * FROM code_days')).not.toEqual([]);
    expect(rules.sweep(START + 30 * DAY + 1)).toEqual(['session1']);
    expect(sql.all('SELECT * FROM code_days')).toEqual([]);
    expect(rules.sessionAccount('session2', START + 30 * DAY)).toBe('person2');
  });
});
