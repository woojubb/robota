/**
 * What has to hold at the moment a code is asked for or used: how many codes an address and a network get,
 * how often one may be tried, and what a right one opens. Written against the SQL port and synchronous, so
 * inside a Durable Object each method is one uninterrupted step. Codes and tokens never reach it, only
 * their digests.
 */
import { dayOf, numberOf, textOf, type ISql, type TRow } from '../sql.js';

import type { ISessionLife } from './cookies.js';
import type { TIssueCode, TRedeem } from './store-port.js';

const DAY_MS = 86_400_000;
export const CODE_LIFETIME_MS = 10 * 60_000;
export const CODE_RESEND_MS = 60_000;
/** Per address and requesting network. */
export const CODES_PER_DAY = 5;
export const CODES_PER_ADDRESS_DAY = 20;
/** Codes one network may ask for over all addresses. */
export const CODES_PER_NETWORK_DAY = 40;
export const CODE_TRIES = 5;
/** The row of a counter that holds an address's total over all networks. */
const EVERY_NETWORK = '*';
/** The row of a counter that holds a network's total over all addresses. */
const WHOLE_NETWORK = '*net';
/** Counts are kept only as long as the day they count. */
const COUNTER_RETENTION_DAYS = 2;

/** The tables of signing in. A change here is a new schema version of every service that has them. */
export const SIGN_IN_SCHEMA: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  'CREATE TABLE IF NOT EXISTS codes (request TEXT PRIMARY KEY, email TEXT NOT NULL, net TEXT NOT NULL, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS codes_address ON codes (email, net)',
  'CREATE TABLE IF NOT EXISTS code_days (address TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (address, net, day))',
];

/** The accounts are the service's own: what one is, and what else happens when somebody signs in. */
export interface ISignInAccounts {
  /** The id of the account of an address. */
  find(email: string): string | undefined;
  /**
   * The account of an address that proved itself, made under `newId` when it has none. Runs in the same
   * step as opening the session: a throw opens none and leaves the code unused. A service that still has
   * work to do for a new account says `isNew` until that work is done, so a sign-in that broke off there
   * is made good by the next.
   */
  admit(input: { email: string; newId: string; address: string; now: number }): {
    userId: string;
    isNew?: boolean;
  };
}

export function createSignInRules(sql: ISql, accounts: ISignInAccounts, session: ISessionLife) {
  function counter(address: string, net: string, day: string): number {
    const row = sql.all(
      'SELECT count FROM code_days WHERE address = ? AND net = ? AND day = ?',
      address,
      net,
      day,
    )[0];
    return numberOf(row ?? {}, 'count');
  }
  function bump(address: string, net: string, day: string): void {
    sql.run(
      'INSERT INTO code_days (address, net, day, count) VALUES (?, ?, ?, 1) ON CONFLICT(address, net, day) DO UPDATE SET count = count + 1',
      address,
      net,
      day,
    );
  }
  const digestsOf = (rows: TRow[]) => rows.map((row) => textOf(row, 'token_hash'));
  /** Answers with the digests of the sessions it ended, so the service drops what hung on them. */
  const endSessionsOf = (userId: string): string[] =>
    digestsOf(sql.all('DELETE FROM sessions WHERE user_id = ? RETURNING token_hash', userId));

  return {
    /**
     * A code belongs to its request: the page names the request when it asks and has to name it again to
     * sign in, so a guess can only be made at the code one was given. A new request of a network replaces
     * that network's earlier one for the address. One per minute and a few a day for each address and
     * network, and a larger number over all networks. The caller answers the same when this refuses.
     */
    issueCode(
      email: string,
      net: string,
      request: string,
      hash: string,
      now: number,
      address: string,
      allowNew: boolean,
    ): TIssueCode {
      return sql.transaction(() => {
        const day = dayOf(now);
        // A network that asked for too many codes is told so, whichever address it names.
        if (counter(WHOLE_NETWORK, net, day) >= CODES_PER_NETWORK_DAY) return 'network_limit';
        // With sign-up closed an address without an account gets no code, and nothing is kept for it.
        if (!allowNew && accounts.find(email) === undefined) return 'closed';
        const previous = sql.all(
          'SELECT issued_at FROM codes WHERE email = ? AND net = ? ORDER BY issued_at DESC LIMIT 1',
          email,
          net,
        )[0];
        if (previous && now - numberOf(previous, 'issued_at') < CODE_RESEND_MS) return 'too_soon';
        if (
          counter(address, net, day) >= CODES_PER_DAY ||
          counter(address, EVERY_NETWORK, day) >= CODES_PER_ADDRESS_DAY
        )
          return 'daily_limit';
        bump(address, net, day);
        bump(address, EVERY_NETWORK, day);
        bump(WHOLE_NETWORK, net, day);
        sql.run(
          'INSERT INTO codes (request, email, net, hash, issued_at, expires_at, tries, spent) VALUES (?, ?, ?, ?, ?, ?, 0, 0)',
          request,
          email,
          net,
          hash,
          now,
          now + CODE_LIFETIME_MS,
        );
        return 'ok';
      });
    },

    /** The mail went out: this code replaces the network's earlier ones for the address. */
    confirmCode(request: string): void {
      sql.transaction(() => {
        const row = sql.all('SELECT email, net FROM codes WHERE request = ?', request)[0];
        if (row)
          sql.run(
            'DELETE FROM codes WHERE email = ? AND net = ? AND request <> ?',
            textOf(row, 'email'),
            textOf(row, 'net'),
            request,
          );
      });
    },

    /**
     * Takes a code back because its mail did not go out. The count of the day is given back only when
     * the service could not send; when the recipient was refused it stays, so naming addresses that
     * refuse mail is not free. The network's earlier code stays valid.
     */
    withdrawCode(request: string, address: string, net: string, refund: boolean): void {
      sql.transaction(() => {
        const row = sql.all('SELECT issued_at FROM codes WHERE request = ?', request)[0];
        if (!row) return;
        sql.run('DELETE FROM codes WHERE request = ?', request);
        if (!refund) return;
        const day = dayOf(numberOf(row, 'issued_at'));
        for (const [who, where] of [
          [address, net],
          [address, EVERY_NETWORK],
          [WHOLE_NETWORK, net],
        ] as const)
          sql.run(
            'UPDATE code_days SET count = MAX(0, count - 1) WHERE address = ? AND net = ? AND day = ?',
            who,
            where,
            day,
          );
      });
    },

    /**
     * Checks a code against the code of its own request, and only that one: a few wrong tries end it. A
     * right one spends every live code of the address and opens a session. A request that is unknown,
     * another address's, spent, expired or ended is `expired`, as one that never got a mail is.
     */
    redeemCode(
      email: string,
      request: string,
      hash: string,
      sessionHash: string,
      newUserId: string,
      now: number,
      address: string,
    ): TRedeem {
      return sql.transaction(() => {
        const row = sql.all('SELECT * FROM codes WHERE request = ?', request)[0];
        if (
          !row ||
          textOf(row, 'email') !== email ||
          numberOf(row, 'spent') === 1 ||
          numberOf(row, 'expires_at') <= now ||
          numberOf(row, 'tries') >= CODE_TRIES
        )
          return { kind: 'expired' } as const;
        if (textOf(row, 'hash') !== hash) {
          sql.run('UPDATE codes SET tries = tries + 1 WHERE request = ?', request);
          return { kind: 'wrong' } as const;
        }
        sql.run('UPDATE codes SET spent = 1 WHERE email = ?', email);
        const admitted = accounts.admit({ email, newId: newUserId, address, now });
        sql.run(
          'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
          sessionHash,
          admitted.userId,
          now,
          now + session.lifetimeMs,
        );
        return { kind: 'ok', ...admitted } as const;
      });
    },

    /** The id of the account a live session belongs to; asking is what counts as using the session. */
    sessionAccount(hash: string, now: number): string | undefined {
      const row = sql.all(
        'SELECT user_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?',
        hash,
        now,
      )[0];
      if (!row) return undefined;
      const end = now + session.lifetimeMs;
      // Every request asks, so the new end is written once it is a day later than the old one.
      if (session.renewed && end - numberOf(row, 'expires_at') >= DAY_MS)
        sql.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', end, hash);
      return textOf(row, 'user_id');
    },

    endSession(hash: string): void {
      sql.run('DELETE FROM sessions WHERE token_hash = ?', hash);
    },

    endSessionsOf,

    /**
     * Drops the sessions and codes of an account that goes, answering like `endSessionsOf`. The counts of
     * the day stay, so signing up again starts nothing anew.
     */
    forgetAccount(userId: string, email?: string): string[] {
      if (email !== undefined) sql.run('DELETE FROM codes WHERE email = ?', email);
      return endSessionsOf(userId);
    },

    /** Drops what is past its time, and answers with the digests of the sessions among it. */
    sweep(now: number): string[] {
      sql.run('DELETE FROM codes WHERE expires_at < ?', now);
      sql.run('DELETE FROM code_days WHERE day < ?', dayOf(now - COUNTER_RETENTION_DAYS * DAY_MS));
      return digestsOf(
        sql.all('DELETE FROM sessions WHERE expires_at < ? RETURNING token_hash', now),
      );
    },
  };
}
