import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { SqliteStorage } from '@robota-sdk/agent-platform';
import type { IDurableObjectSqlStorage } from '@robota-sdk/agent-platform/cloudflare';
import { describe, expect, it } from 'vitest';

import {
  migrateMemberProjectDailyUnits,
  migrateMemberProjectDailyUnitsToMillion,
} from './member-limit-migration.js';

function oldStore(): { db: DatabaseSync; storage: IDurableObjectSqlStorage } {
  const db = new DatabaseSync(':memory:');
  new SqliteStorage({
    all: (query, ...values) =>
      db.prepare(query).all(...values) as Record<string, string | number | null>[],
    run: (query, ...values) => void db.prepare(query).run(...values),
    transaction: (work) => work(),
  });
  return {
    db,
    storage: {
      sql: {
        exec: (query, ...values) => ({
          toArray: () => db.prepare(query).all(...(values as SQLInputValue[])),
        }),
      },
      transaction: (work) => work(),
    },
  };
}

function putProject(db: DatabaseSync, id: string, dailyUnitLimit: number, ownerId?: string): void {
  const body = JSON.stringify({
    id,
    name: id,
    createdAt: '2026-12-19T00:00:00.000Z',
    status: 'active',
    limits: { maxConcurrentRuns: 1, dailyUnitLimit },
    ...(ownerId === undefined ? {} : { ownerId }),
  });
  db.prepare('INSERT INTO projects (id, created_at, body) VALUES (?, ?, ?)').run(
    id,
    '2026-12-19T00:00:00.000Z',
    body,
  );
}

function limitOf(db: DatabaseSync, id: string): number {
  return Number(
    db
      .prepare(
        "SELECT json_extract(body, '$.limits.dailyUnitLimit') AS n FROM projects WHERE id = ?",
      )
      .get(id)?.n,
  );
}

describe('hosted member project limit migration', () => {
  it('raises stored former member defaults without changing custom or operator limits or usage', () => {
    const { db, storage } = oldStore();
    putProject(db, 'old-member', 200_000, 'account-1');
    putProject(db, 'lower-custom', 100_000, 'account-2');
    putProject(db, 'higher-custom', 600_000, 'account-3');
    putProject(db, 'operator', 200_000);
    db.prepare(
      'INSERT INTO usage_days (project_id, day, capability, units, runs) VALUES (?, ?, ?, ?, ?)',
    ).run('old-member', '2026-12-20', 'agent.run@1', 179_497, 19);

    migrateMemberProjectDailyUnits(storage);

    expect(limitOf(db, 'old-member')).toBe(400_000);
    expect(limitOf(db, 'lower-custom')).toBe(100_000);
    expect(limitOf(db, 'higher-custom')).toBe(600_000);
    expect(limitOf(db, 'operator')).toBe(200_000);
    expect(
      db.prepare('SELECT units, runs FROM usage_days WHERE project_id = ?').get('old-member'),
    ).toEqual({ units: 179_497, runs: 19 });
  });

  it('does not override a later explicit operator setting on restart', () => {
    const { db, storage } = oldStore();
    putProject(db, 'member', 200_000, 'account-1');
    migrateMemberProjectDailyUnits(storage);
    db.prepare(
      "UPDATE projects SET body = json_set(body, '$.limits.dailyUnitLimit', 200000) WHERE id = ?",
    ).run('member');

    migrateMemberProjectDailyUnits(storage);

    expect(limitOf(db, 'member')).toBe(200_000);
    expect(
      db
        .prepare("SELECT value FROM meta WHERE key = 'hosted_member_project_daily_units_400000'")
        .get(),
    ).toEqual({ value: 'done' });
  });

  it('raises former member defaults through both migrations without changing usage or other limits', () => {
    const { db, storage } = oldStore();
    putProject(db, 'old-member', 200_000, 'account-1');
    putProject(db, 'former-member', 400_000, 'account-2');
    putProject(db, 'lower-custom', 100_000, 'account-3');
    putProject(db, 'higher-custom', 600_000, 'account-4');
    putProject(db, 'operator', 400_000);
    db.prepare(
      'INSERT INTO usage_days (project_id, day, capability, units, runs) VALUES (?, ?, ?, ?, ?)',
    ).run('former-member', '2026-12-20', 'agent.run@1', 358_704, 35);

    migrateMemberProjectDailyUnits(storage);
    migrateMemberProjectDailyUnitsToMillion(storage);

    expect(limitOf(db, 'old-member')).toBe(1_000_000);
    expect(limitOf(db, 'former-member')).toBe(1_000_000);
    expect(limitOf(db, 'lower-custom')).toBe(100_000);
    expect(limitOf(db, 'higher-custom')).toBe(600_000);
    expect(limitOf(db, 'operator')).toBe(400_000);
    expect(
      db.prepare('SELECT units, runs FROM usage_days WHERE project_id = ?').get('former-member'),
    ).toEqual({ units: 358_704, runs: 35 });
    expect(
      db
        .prepare("SELECT value FROM meta WHERE key = 'hosted_member_project_daily_units_1000000'")
        .get(),
    ).toEqual({ value: 'done' });
  });

  it('raises an indistinguishable custom 400,000 limit once and keeps later operator changes', () => {
    const { db, storage } = oldStore();
    putProject(db, 'member', 400_000, 'account-1');
    migrateMemberProjectDailyUnits(storage);
    migrateMemberProjectDailyUnitsToMillion(storage);
    expect(limitOf(db, 'member')).toBe(1_000_000);

    db.prepare(
      "UPDATE projects SET body = json_set(body, '$.limits.dailyUnitLimit', 400000) WHERE id = ?",
    ).run('member');
    migrateMemberProjectDailyUnits(storage);
    migrateMemberProjectDailyUnitsToMillion(storage);
    expect(limitOf(db, 'member')).toBe(400_000);
  });
});
