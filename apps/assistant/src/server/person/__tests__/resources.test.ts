import type { IResourceEvent } from '@robota-sdk/agent-platform/client';
import { expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';
import { setting as agenda } from '../../agenda/__tests__/setting';
import { HOUR, MINUTE, setting as conversation } from '../../delivery/__tests__/conversation';
import type { TMailAnswer } from '../ports';

const due = Date.parse('2026-12-20T00:00:00Z');
const papers = { kind: 'remind', title: 'Tax papers', date: '2026-12-20', time: '09:00' } as const;
const uuid = '00000000-0000-4000-8000-000000000001';

function recorder() {
  const seen: IResourceEvent[] = [];
  let sequence = 0;
  return {
    seen,
    resources: {
      newId: () => uuid.slice(0, -12) + String(++sequence).padStart(12, '0'),
      record(event: IResourceEvent) {
        seen.push(event);
        return Promise.resolve({ recorded: true });
      },
    },
  };
}

it('records a committed occurrence once without a model, even after duplicate wakes and restart', async () => {
  const { resources, seen } = recorder();
  const s = agenda({ host: { resources } });
  await s.add(papers);
  s.seen.breaks = papers.title;
  await s.until(due);
  expect(seen).toEqual([]);
  s.seen.breaks = undefined;
  await s.until(due + MINUTE);
  s.person.wake();
  s.restart();
  s.person.wake();
  await s.calm();
  expect(seen).toEqual([
    {
      id: expect.stringMatching(/^[a-f0-9-]{36}$/u) as string,
      at: new Date(due + MINUTE).toISOString(),
      service: 'scheduler',
      action: 'trigger',
      unit: 'occurrence',
      outcome: 'triggered',
    },
  ]);
  expect(s.world.reserved).toEqual([]);
});

it('replays the original event after a lost acknowledgement across UTC midnight without mailing twice', async () => {
  const { resources, seen } = recorder();
  resources.record = async (event) => {
    seen.push(event);
    if (seen.length === 1) throw new Error('response lost');
    return { recorded: false };
  };
  const now = due - 10_000;
  const { s, world, tell } = conversation({
    now: new Date(now).toISOString(),
    host: { resources },
  });
  tell('Tax papers.', now);
  await s.until(now);
  expect(seen).toHaveLength(1);
  s.restart();
  await s.until(due + HOUR);
  expect(world.mailed).toHaveLength(1);
  const event = {
    id: uuid,
    at: new Date(now).toISOString(),
    service: 'email',
    action: 'reminder',
    unit: 'message',
    outcome: 'accepted',
  };
  expect(seen).toEqual([event, event]);
  expect(world.alarm).toBeNull();
});

it.each([
  [['later', 'taken'], 'accepted'],
  [['refused'], 'failed'],
  [['unknown', 'refused'], 'unknown'],
  [['unknown', 'unknown'], 'unknown'],
] as const)('counts a reminder with answers %j as one %s message', async (answers, outcome) => {
  const { resources, seen } = recorder();
  const left: TMailAnswer[] = [...answers];
  const { s, tell } = conversation({
    now: new Date(due).toISOString(),
    host: { resources, mail: async () => left.shift() ?? 'taken' },
  });
  tell('Tax papers.', due);
  await s.until(due + HOUR);
  expect(seen).toMatchObject([{ service: 'email', action: 'reminder', outcome }]);
  expect(left).toEqual([]);
});

it('reports no mail on a cancelled notification or a rolled back change', async () => {
  const { resources, seen } = recorder();
  const { s, tell, shown } = conversation({ host: { resources } });
  await shown(tell('Private reminder', s.world.now));
  expect(() =>
    s.core.change(() => {
      s.ports.usage.trigger();
      throw new Error('rolled back');
    }),
  ).toThrow('rolled back');
  await s.until(s.world.now + HOUR);
  expect(seen).toEqual([]);
});

it('keeps a bounded retry queue and never republishes a lost observation after expiry', async () => {
  const { resources, seen } = recorder();
  resources.record = async (event) => {
    seen.push(event);
    throw new Error('offline');
  };
  const s = stage({ host: { resources } });
  s.core.change(() => s.ports.usage.trigger());
  await s.until(s.world.now + 26 * HOUR);
  expect(seen.length).toBeGreaterThan(1);
  expect(new Set(seen.map((event) => event.id))).toEqual(new Set([uuid]));
  expect(s.world.alarm).toBeNull();
  expect(s.sql.all('SELECT * FROM usage_outbox')).toEqual([]);
});

it('counts a late lookup only when it is told, even if the preparation is replayed', async () => {
  const { resources, seen } = recorder();
  const s = agenda({ host: { resources } });
  await s.add({ ...papers, kind: 'look' });
  await s.until(due + MINUTE);
  const work = s.seen.started.at(-1);
  if (!work) throw new Error('No lookup was prepared');
  expect(seen).toEqual([]);
  s.ports.own.ended(work, { failed: 'unavailable' });
  s.ports.own.ended(work, { failed: 'unavailable' });
  await s.until(due + HOUR);
  expect(seen).toMatchObject([{ service: 'scheduler', action: 'trigger', outcome: 'triggered' }]);
});

it('adds the reporting queue when opening an older object without backfilling its previous activity', async () => {
  const { resources, seen } = recorder();
  const s = stage({ host: { resources } });
  s.sql.run("DELETE FROM steps WHERE part = 'usage'");
  s.sql.run('DROP TABLE usage_outbox');
  s.sql.run("UPDATE steps SET done = 1 WHERE part = 'delivery'");
  s.sql.run('ALTER TABLE deliveries DROP COLUMN shown');
  s.restart();
  expect(s.sql.all('SELECT shown FROM deliveries')).toEqual([]);
  expect(s.ports.profile.get().email).toBe('jiwoo@example.com');
  expect(seen).toEqual([]);
  s.core.change(() => s.ports.usage.trigger());
  await s.until(s.world.now + MINUTE);
  expect(seen).toHaveLength(1);
});

it('does not undo an accepted mail when the usage store cannot accept the observation', async () => {
  const { resources, seen } = recorder();
  const { s, world, tell } = conversation({ host: { resources } });
  s.sql.run(
    "CREATE TRIGGER reject_usage BEFORE INSERT ON usage_outbox BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  tell('Private reminder', s.world.now);
  await s.until(s.world.now + HOUR);
  expect(world.mailed).toHaveLength(1);
  expect(world.logs).toContainEqual({ event: 'usage omitted', detail: { reason: 'storage' } });
  expect(seen).toEqual([]);
});

it.each([
  ['taken', 'accepted'],
  ['unknown', 'unknown'],
  ['later', 'cancelled'],
] as const)(
  'keeps the %s reply if the app displays a reminder while its mail is in flight',
  async (fate, outcome) => {
    const { resources, seen } = recorder();
    const { s, tell, shown } = conversation({ host: { resources } });
    const pos = tell('Private reminder', s.world.now);
    let sent = 0;
    s.host.mail = async () => {
      sent++;
      await shown(pos);
      return fate;
    };
    await s.until(s.world.now + HOUR);
    expect(seen).toMatchObject([{ service: 'email', action: 'reminder', outcome }]);
    expect(sent).toBe(1);
  },
);

it('preserves uncertainty when a notification stops another mailing attempt', async () => {
  const { resources, seen } = recorder();
  const { s, tell, shown, world } = conversation({ host: { resources } });
  world.mailAnswer = 'unknown';
  const pos = tell('Private reminder', world.now);
  await s.until(world.now);
  await shown(pos);
  await shown(pos);
  await s.until(world.now + HOUR);
  expect(seen).toMatchObject([{ service: 'email', action: 'reminder', outcome: 'unknown' }]);
  expect(world.mailed).toHaveLength(1);
});
