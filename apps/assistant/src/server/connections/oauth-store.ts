/** Durable browser sign-in and refresh state belong to the same person as the approved call. */
import { textOf } from '@robota-sdk/service-kit';

import type { ICore } from '../person/core';
import { refuse } from '../person/feature';
import { authorization, redeem, renew, revoke, type ICredential, type IGrant, type ILogin } from './oauth-client';

export const OAUTH_TABLES = [
  'ALTER TABLE connection_credentials ADD COLUMN grant_json TEXT',
  'ALTER TABLE connection_credentials ADD COLUMN reconnect INTEGER NOT NULL DEFAULT 0',
  `CREATE TABLE connection_logins (session TEXT PRIMARY KEY, state TEXT NOT NULL,
    expires_at INTEGER NOT NULL, login TEXT NOT NULL) WITHOUT ROWID`,
];

export function createOAuth(core: ICore, publicUrl: string) {
  const { sql } = core;
  const renewing = new Map<string, Promise<string | undefined>>();
  const pending = new Map<string, symbol>();
  let leaving = false;
  const credential = (id: string) => sql.all(
    'SELECT token, grant_json, reconnect FROM connection_credentials WHERE connection_id = ?', id,
  )[0];
  const forget = (session: string) => {
    pending.delete(session);
    sql.run('DELETE FROM connection_logins WHERE session = ?', session);
  };

  /** If a refresh response is lost, a restart must not spend a rotating refresh token again. */
  async function refresh(id: string, grant: IGrant) {
    sql.run('UPDATE connection_credentials SET reconnect = 1 WHERE connection_id = ?', id);
    try {
      const next = await renew(grant, core.now());
      if (!credential(id) || leaving) {
        await revoke(next);
        return undefined;
      }
      sql.run('UPDATE connection_credentials SET token = ?, grant_json = ?, reconnect = 0 WHERE connection_id = ?',
        next.token, JSON.stringify(next.grant), id);
      return next.token;
    } catch {
      return undefined;
    } finally {
      renewing.delete(id);
    }
  }

  return {
    forget,
    leave() {
      leaving = true;
      pending.clear();
      sql.run('DELETE FROM connection_logins');
    },
    async start(name: string, url: string, session: string) {
      const operation = Symbol();
      forget(session);
      pending.set(session, operation);
      try {
        const { state, login, redirect } = await authorization(name, url, publicUrl);
        if (leaving || pending.get(session) !== operation) refuse('conflict');
        core.change(() => sql.run('INSERT INTO connection_logins VALUES (?, ?, ?, ?)',
          session, state, core.now() + 10 * 60_000, JSON.stringify(login)));
        return redirect;
      } finally {
        if (pending.get(session) === operation) pending.delete(session);
      }
    },
    async complete<T>(session: string, body: Record<string, unknown>, save: (
      login: ILogin, credential: ICredential, current: () => boolean,
    ) => Promise<T>) {
      const state = body['state'];
      if (typeof state !== 'string') refuse('invalid');
      const row = sql.all(`SELECT login FROM connection_logins
        WHERE session = ? AND state = ? AND expires_at > ?`, session, state, core.now())[0] ?? refuse('invalid');
      forget(session);
      const login = JSON.parse(textOf(row, 'login')) as ILogin;
      const code = body['code'];
      if (typeof code !== 'string' || !code || code.length > 4_096 ||
          body['issuer'] !== login.issuer) refuse('invalid');
      const operation = Symbol();
      pending.set(session, operation);
      const current = () => !leaving && pending.get(session) === operation;
      try {
        const received = await redeem(login, code, core.now());
        try {
          if (!current()) refuse('conflict');
          return await save(login, received, current);
        } catch (error) {
          await revoke(received);
          throw error;
        }
      } finally {
        if (current()) pending.delete(session);
      }
    },
    view(id: string) {
      const row = credential(id);
      if (!row?.['grant_json']) return row?.['reconnect'] === 1 ? { needsSignIn: true } : {};
      const grant = JSON.parse(textOf(row, 'grant_json')) as IGrant;
      return {
        issuer: grant.issuer, scope: grant.scope,
        needsSignIn: (row['reconnect'] === 1 && !renewing.has(id)) ||
          (!grant.refresh && grant.expiresAt !== undefined && grant.expiresAt <= core.now()),
      };
    },
    async access(id: string) {
      const active = renewing.get(id);
      if (active) return active;
      const row = credential(id);
      if (!row || row['reconnect'] === 1) return undefined;
      if (row['grant_json']) {
        const grant = JSON.parse(textOf(row, 'grant_json')) as IGrant;
        if (grant.expiresAt !== undefined && grant.expiresAt <= core.now()) {
          const work = refresh(id, grant);
          renewing.set(id, work);
          return work;
        }
      }
      return textOf(row, 'token');
    },
    resultFilter(id: string) {
      const row = credential(id);
      const refresh = row?.['grant_json']
        ? (JSON.parse(textOf(row, 'grant_json')) as IGrant).refresh : undefined;
      return (value: string | undefined) => refresh && value?.includes(refresh) ? undefined : value;
    },
    rejected(id: string, token: string) {
      sql.run('UPDATE connection_credentials SET reconnect = 1 WHERE connection_id = ? AND token = ?', id, token);
    },
    prepareRevocation(id: string) {
      const row = credential(id);
      if (!row?.['grant_json']) return undefined;
      const stored = { token: textOf(row, 'token'), grant: JSON.parse(textOf(row, 'grant_json')) as IGrant };
      // During refresh or after a lost reply the stored pair may already have been rotated.
      // Acknowledging those old tokens cannot establish revocation of the current grant.
      return async () => {
        const status = await revoke(stored);
        return status === 'confirmed' && row['reconnect'] === 1 ? 'unconfirmed' as const : status;
      };
    },
  };
}
