/** Browser-issued one-use pairing for a user-owned local companion. No tool authority is granted here. */
import { randomId, base64Url, type TRow, textOf, numberOf } from '@robota-sdk/service-kit';

import type { ICompanionView } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IHost } from '../person/ports';
import type { IPorts } from '../person/ports';

const CODE_LIFE_MS = 5 * 60_000;
const MAX_COMPANIONS = 4;
const CODE = /^([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{43})$/u;
const NAME = /^[^\p{Cc}\p{Cf}]{1,80}$/u;

export const COMPANION_TABLES = [[
  `CREATE TABLE companion_pairing (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), digest TEXT NOT NULL,
    expires_at INTEGER NOT NULL)`,
  `CREATE TABLE companions (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, token_digest TEXT NOT NULL UNIQUE,
    paired_at INTEGER NOT NULL, last_seen_at INTEGER)`,
]] as const;

/** Only high-entropy random bearer strings reach this digest; no device credential is exported. */
async function digest(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
}

export function companionPerson(code: unknown): string | undefined {
  if (typeof code !== 'string') return undefined;
  return CODE.exec(code)?.[1];
}

function view(row: TRow): ICompanionView {
  return {
    id: textOf(row, 'id'),
    name: textOf(row, 'name'),
    pairedAt: new Date(numberOf(row, 'paired_at')).toISOString(),
    ...(row['last_seen_at'] === null ? {} : {
      lastSeenAt: new Date(numberOf(row, 'last_seen_at')).toISOString(),
    }),
  };
}

export function createCompanions(core: ICore, host: IHost, ports: IPorts) {
  const listed = (): ICompanionView[] =>
    core.sql.all('SELECT * FROM companions ORDER BY paired_at, id').map(view);
  const authenticate = async (token: unknown): Promise<ICompanionView> => {
    if (typeof token !== 'string' || companionPerson(token) !== host.person()) refuse('forbidden');
    const hash = await digest(token);
    return core.change(() => {
      const row = core.sql.all('SELECT * FROM companions WHERE token_digest = ?', hash)[0];
      if (!row) refuse('forbidden');
      core.sql.run('UPDATE companions SET last_seen_at = ? WHERE id = ?', core.now(), textOf(row, 'id'));
      return view(row);
    });
  };
  const feature = {
    name: 'companions',
    tables: COMPANION_TABLES,
    routes: {
      'GET /companions': ({ session }) => {
        if (!session) refuse('forbidden');
        return { companions: listed() };
      },
      'POST /companion-pair-code': async ({ session }) => {
        if (!session) refuse('forbidden');
        const code = `${host.person()}.${randomId(32)}`;
        const hash = await digest(code);
        const expiresAt = core.now() + CODE_LIFE_MS;
        core.change(() => {
          core.sql.run('DELETE FROM companion_pairing');
          core.sql.run(
            'INSERT INTO companion_pairing (singleton, digest, expires_at) VALUES (1, ?, ?)',
            hash, expiresAt,
          );
        });
        return { code, expiresAt: new Date(expiresAt).toISOString() };
      },
      'DELETE /companions/:id': ({ session, params: [id = ''] }) => {
        if (!session) refuse('forbidden');
        const affected = core.change(() => {
          const aliases = ports.companions.revokeDevice(id);
          core.sql.run('DELETE FROM companions WHERE id = ?', id);
          return aliases;
        });
        affected.forEach((alias) => ports.turns.connectionChanged(alias));
        if (affected.length > 0) ports.turns.kick();
        return { removed: true as const };
      },
      'POST /companion-claim': async ({ session, body }) => {
        if (session) refuse('forbidden');
        const code = body['code'];
        const name = body['name'];
        if (typeof code !== 'string' || companionPerson(code) !== host.person() ||
            typeof name !== 'string' ||
            !NAME.test(name) || name.trim() !== name) refuse('invalid');
        const hash = await digest(code);
        const token = `${host.person()}.${randomId(32)}`;
        const tokenDigest = await digest(token);
        return core.change(() => {
          const row = core.sql.all('SELECT digest, expires_at FROM companion_pairing WHERE singleton = 1')[0];
          if (!row || row['digest'] !== hash || numberOf(row, 'expires_at') <= core.now())
            refuse('code_expired');
          if (listed().length >= MAX_COMPANIONS) refuse('full');
          core.sql.run('DELETE FROM companion_pairing');
          const id = core.newId();
          core.sql.run(
            `INSERT INTO companions (id, name, token_digest, paired_at)
             VALUES (?, ?, ?, ?)`,
            id, name, tokenDigest, core.now(),
          );
          return { id, token };
        });
      },
      'POST /companion-verify': async ({ session, body }) => {
        if (session) refuse('forbidden');
        await authenticate(body['token']);
        return { paired: true as const };
      },
    },
    export: () => ({ companions: listed() }),
  } satisfies IFeature;
  return { feature, authenticate };
}
