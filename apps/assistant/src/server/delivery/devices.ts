/** The browsers that take notifications. Each belongs to the session that subscribed it. */
import { bounded, isPushDevice } from '@robota-sdk/service-kit';

import { LIMITS, type IDeviceInput } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';

export const DEVICE_TABLE = `CREATE TABLE devices (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  label TEXT NOT NULL, session TEXT NOT NULL, since INTEGER NOT NULL)`;

const LABEL_CHARS = 80;

function checked(body: Record<string, unknown>): IDeviceInput {
  const keys = (body['keys'] ?? {}) as Record<string, unknown>;
  const device = {
    endpoint: String(body['endpoint']),
    keys: { p256dh: String(keys['p256dh']), auth: String(keys['auth']) },
    label: bounded(body['label'], LABEL_CHARS, { allowEmpty: true }) ?? refuse('invalid'),
  };
  return isPushDevice(device) ? device : refuse('invalid');
}

export function createDevices(core: ICore) {
  const { sql } = core;
  const count = () => Number(sql.all('SELECT COUNT(*) AS n FROM devices')[0]?.['n'] ?? 0);

  /** Does it, tells the pages when there are more or fewer devices now, and says how many. */
  function counted(work: () => void): number {
    return core.change((change) => {
      const before = count();
      work();
      const after = count();
      if (after !== before) change.touch('profile');
      return after;
    });
  }

  return {
    count,
    all: (): IDeviceInput[] =>
      sql.all('SELECT * FROM devices ORDER BY since, rowid').map((row) => ({
        endpoint: String(row['endpoint']),
        keys: { p256dh: String(row['p256dh']), auth: String(row['auth']) },
        label: String(row['label']),
      })),
    keep(body: Record<string, unknown>, session: string): number {
      const { endpoint, keys, label } = checked(body);
      return counted(() => {
        // A browser has one subscription: whatever its session had before is worth nothing now.
        sql.run('DELETE FROM devices WHERE session = ? OR endpoint = ?', session, endpoint);
        sql.run(
          'INSERT INTO devices (endpoint, p256dh, auth, label, session, since) VALUES (?, ?, ?, ?, ?, ?)',
          endpoint,
          keys.p256dh,
          keys.auth,
          label,
          session,
          core.now(),
        );
        sql.run(
          'DELETE FROM devices WHERE endpoint NOT IN (SELECT endpoint FROM devices ORDER BY since DESC, rowid DESC LIMIT ?)',
          LIMITS.devices,
        );
      });
    },
    drop: (endpoint: string) =>
      counted(() => sql.run('DELETE FROM devices WHERE endpoint = ?', endpoint)),
    sessionEnded(session: string): void {
      if (sql.all('SELECT 1 FROM devices WHERE session = ?', session).length > 0)
        counted(() => sql.run('DELETE FROM devices WHERE session = ?', session));
    },
    export: () =>
      sql.all('SELECT label, since FROM devices ORDER BY since, rowid').map((row) => ({
        label: String(row['label']),
        since: new Date(Number(row['since'])).toISOString(),
      })),
  };
}
export type TDevices = ReturnType<typeof createDevices>;
