/** Observations leave only after the same change as the decision that makes them true. */
import { within } from '@robota-sdk/service-kit';

import { LIMITS } from '../../shared/contract';
import { CHECK_ADDRESS } from '../directory/people';
import type { ICore } from './core';
import type { IFeature } from './feature';
import type { IHost, IPorts } from './ports';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Cover a day's worth of the full agenda, its briefing, reminder mails and letters during an outage.
const CAPACITY = LIMITS.entries + 1 + LIMITS.reminderMailsPerDay + LIMITS.lettersPerDay;
// Leave capacity for foreground work, even when a full agenda comes due at once.
const BATCH = 4;

export function createUsage(core: ICore, host: IHost, ports: IPorts) {
  const { sql } = core;
  const { resources } = host;

  function keep(action: string, outcome: string): void {
    if (!resources) return;
    try {
      if (ports.profile.get().email === CHECK_ADDRESS) return;
      core.change(() => {
        if (sql.all('SELECT 1 FROM usage_outbox LIMIT 1 OFFSET ?', CAPACITY - 1).length) {
          host.log('usage omitted', { reason: 'capacity' });
          return;
        }
        const now = core.now();
        sql.run(
          'INSERT INTO usage_outbox (id, observed, action, outcome, due) VALUES (?, ?, ?, ?, ?)',
          resources.newId(),
          now,
          action,
          outcome,
          now,
        );
      });
    } catch {
      // A metering failure must never retry a letter or roll back an occurrence.
      host.log('usage omitted', { reason: 'storage' });
    }
  }

  const port: IPorts['usage'] = {
    trigger: () => keep('trigger', 'triggered'),
    mail: (action, outcome) => keep(action, outcome),
  };

  function publish(now: number): void {
    if (!resources) return;
    for (const item of sql.all(
      'SELECT * FROM usage_outbox WHERE due <= ? ORDER BY due, rowid LIMIT ?',
      now,
      BATCH,
    )) {
      const id = String(item['id']);
      const observed = Number(item['observed']);
      if (observed + DAY <= now) {
        sql.run('DELETE FROM usage_outbox WHERE id = ?', id);
        host.log('usage omitted', { reason: 'expired' });
        continue;
      }
      // Claim before sending. A crash or lost acknowledgement replays the exact original event.
      const delay = Math.min(2 ** Number(item['tries']), 60) * MINUTE;
      sql.run(
        'UPDATE usage_outbox SET due = ?, tries = tries + 1 WHERE id = ?',
        Math.min(observed + DAY, now + delay),
        id,
      );
      const action = String(item['action']);
      const event = {
        id,
        at: new Date(observed).toISOString(),
        action,
        outcome: String(item['outcome']),
        ...(action === 'trigger'
          ? { service: 'scheduler', unit: 'occurrence' }
          : { service: 'email', unit: 'message' }),
      };
      core.beside('report usage', async () => {
        const ack = await within(10_000, resources.record(event));
        // Both a new insert and an acknowledged replay settle the local record.
        if (typeof ack.recorded === 'boolean')
          core.change(() => sql.run('DELETE FROM usage_outbox WHERE id = ?', id));
      });
    }
    // Release the alarm between batches, without delaying other features or tripping the lost wake guard.
    sql.run('UPDATE usage_outbox SET due = ? WHERE due <= ?', now + 1_000, now);
  }

  const feature = {
    name: 'usage',
    tables: [
      [
        'CREATE TABLE usage_outbox (id TEXT PRIMARY KEY, observed INTEGER NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, due INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)',
        'CREATE INDEX usage_due ON usage_outbox (due)',
      ],
    ],
    wakeAt() {
      if (!resources) return undefined;
      const at = sql.all('SELECT MIN(due) AS at FROM usage_outbox')[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    onWake: (now) => core.change(() => publish(now)),
  } satisfies IFeature;
  return { port, feature };
}
