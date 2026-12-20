import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { SqliteStorage } from '@robota-sdk/agent-platform';
import type { IDurableObjectSqlStorage } from '@robota-sdk/agent-platform/cloudflare';
import { describe, expect, it } from 'vitest';

import { migrateDeliverySmokeDailyUnits } from './delivery-smoke-limit-migration.js';

const PROJECT = 'p_abcdefghijklmnop';
const OTHER = 'p_1234567890abcdef';
const MARKER = 'hosted_delivery_smoke_daily_units_50000';

function oldStore() {
  const db = new DatabaseSync(':memory:');
  new SqliteStorage({
    all: (query, ...values) =>
      db.prepare(query).all(...values) as Record<string, string | number | null>[],
    run: (query, ...values) => void db.prepare(query).run(...values),
    transaction: (work) => work(),
  });
  const storage: IDurableObjectSqlStorage & { transactionSync<T>(work: () => T): T } = {
    sql: {
      exec: (query, ...values) => ({
        toArray: () => db.prepare(query).all(...(values as SQLInputValue[])),
      }),
    },
    transaction: (work) => work(),
    transactionSync: (work) => {
      db.exec('SAVEPOINT delivery_limit');
      try {
        const result = work();
        db.exec('RELEASE delivery_limit');
        return result;
      } catch (error) {
        db.exec('ROLLBACK TO delivery_limit');
        db.exec('RELEASE delivery_limit');
        throw error;
      }
    },
  };
  return { db, storage };
}

function putProject(
  db: DatabaseSync,
  id: string,
  { name = 'delivery-smoke', ownerId, status = 'active', dailyUnitLimit = 20_000 } = {} as {
    name?: string;
    ownerId?: string | null;
    status?: string;
    dailyUnitLimit?: number;
  },
): void {
  const body = JSON.stringify({
    id,
    name,
    status,
    limits: { maxConcurrentRuns: 3, dailyUnitLimit },
    createdAt: '2026-12-20T00:00:00.000Z',
    ...(ownerId === undefined ? {} : { ownerId }),
  });
  db.prepare('INSERT INTO projects (id, created_at, body) VALUES (?, ?, ?)').run(
    id,
    '2026-12-20T00:00:00.000Z',
    body,
  );
}

function bodyOf(db: DatabaseSync, id: string): Record<string, unknown> {
  return JSON.parse(
    String(db.prepare('SELECT body FROM projects WHERE id = ?').get(id)?.body),
  ) as Record<string, unknown>;
}

const markerOf = (db: DatabaseSync) =>
  db.prepare('SELECT value FROM meta WHERE key = ?').get(MARKER);

describe('delivery project limit migration', () => {
  it('raises only the uniquely identified operator project and keeps usage, keys and other limits', () => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT);
    putProject(db, OTHER, { name: 'another operator project' });
    db.prepare(
      'INSERT INTO usage_days (project_id, day, capability, units, runs) VALUES (?, ?, ?, ?, ?)',
    ).run(PROJECT, '2026-12-20', 'agent.run@1', 19_916, 19);
    db.prepare(
      'INSERT INTO keys (project_id, id, digest, created_at, body) VALUES (?, ?, ?, ?, ?)',
    ).run(
      PROJECT,
      'k_abcdefghijklmnop',
      'digest',
      '2026-12-20T00:00:00.000Z',
      '{"label":"delivery"}',
    );
    const otherBefore = bodyOf(db, OTHER);
    const keyBefore = db.prepare('SELECT * FROM keys WHERE project_id = ?').get(PROJECT);

    expect(migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toBe('changed');

    expect(bodyOf(db, PROJECT)).toMatchObject({
      id: PROJECT,
      name: 'delivery-smoke',
      status: 'active',
      limits: { maxConcurrentRuns: 3, dailyUnitLimit: 50_000 },
    });
    expect(bodyOf(db, OTHER)).toEqual(otherBefore);
    expect(
      db.prepare('SELECT units, runs FROM usage_days WHERE project_id = ?').get(PROJECT),
    ).toEqual({ units: 19_916, runs: 19 });
    expect(db.prepare('SELECT * FROM keys WHERE project_id = ?').get(PROJECT)).toEqual(keyBefore);
    expect(markerOf(db)).toEqual({ value: PROJECT });
  });

  it('runs only in production and only for a real project id', () => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT);
    for (const [environment, id] of [
      ['staging', PROJECT],
      [undefined, PROJECT],
      ['production', 'not-a-project-id'],
      ['production', undefined],
    ] as const)
      expect(migrateDeliverySmokeDailyUnits(storage, environment, id)).toBe('skipped');
    expect(bodyOf(db, PROJECT)).toMatchObject({ limits: { dailyUnitLimit: 20_000 } });
    expect(markerOf(db)).toBeUndefined();
  });

  it('accepts a member with the same name but refuses a wrong key identity', () => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT);
    expect(migrateDeliverySmokeDailyUnits(storage, 'production', OTHER)).toBe('skipped');
    putProject(db, OTHER, { ownerId: 'a_member_account' });
    expect(migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toBe('changed');
    expect(bodyOf(db, PROJECT)).toMatchObject({ limits: { dailyUnitLimit: 50_000 } });
    expect(bodyOf(db, OTHER)).toMatchObject({ limits: { dailyUnitLimit: 20_000 } });
  });

  it('refuses multiple operator projects with the same name', () => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT);
    putProject(db, OTHER);
    expect(migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toBe('skipped');
    expect(bodyOf(db, PROJECT)).toMatchObject({ limits: { dailyUnitLimit: 20_000 } });
    expect(markerOf(db)).toBeUndefined();
  });

  it.each([
    { status: 'suspended' },
    { ownerId: 'a_member_account' },
    { ownerId: null },
    { dailyUnitLimit: 10_000 },
    { dailyUnitLimit: 50_000 },
  ])('refuses an inactive, owned or custom-limit target (%o)', (overrides) => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT, overrides);
    const before = bodyOf(db, PROJECT);
    expect(migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toBe('skipped');
    expect(bodyOf(db, PROJECT)).toEqual(before);
    expect(markerOf(db)).toBeUndefined();
  });

  it('does not override a later operator change on restart', () => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT);
    expect(migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toBe('changed');
    db.prepare(
      "UPDATE projects SET body = json_set(body, '$.limits.dailyUnitLimit', 20000) WHERE id = ?",
    ).run(PROJECT);
    expect(migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toBe('already');
    expect(bodyOf(db, PROJECT)).toMatchObject({ limits: { dailyUnitLimit: 20_000 } });
    expect(markerOf(db)).toEqual({ value: PROJECT });
  });

  it('rolls the limit back if the marker cannot be written', () => {
    const { db, storage } = oldStore();
    putProject(db, PROJECT);
    db.exec(
      `CREATE TRIGGER reject_delivery_marker BEFORE INSERT ON meta
       WHEN NEW.key = '${MARKER}' BEGIN SELECT RAISE(ABORT, 'marker unavailable'); END`,
    );
    expect(() => migrateDeliverySmokeDailyUnits(storage, 'production', PROJECT)).toThrow(
      'marker unavailable',
    );
    expect(bodyOf(db, PROJECT)).toMatchObject({ limits: { dailyUnitLimit: 20_000 } });
    expect(markerOf(db)).toBeUndefined();
  });
});
