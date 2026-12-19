import { describe, expect, it } from 'vitest';

import { nodeSql } from '../../testing/node/index.js';
import { createDayCounts } from '../days.js';
import { bringObjectUp, hasObjectTables, takeSteps } from '../steps.js';

const part = (...tables: string[][]) => [{ name: 'part', tables }];
const FIRST = ['CREATE TABLE a (n INTEGER)'];
const SECOND = ['ALTER TABLE a ADD COLUMN m INTEGER'];

describe('the tables of an object', () => {
  it('come only with opening, one step of each part once and in order', () => {
    const { sql } = nodeSql();
    expect(hasObjectTables(sql)).toBe(false);
    for (const steps of [[FIRST], [FIRST, SECOND], [FIRST, SECOND]])
      bringObjectUp(sql, [], part(...steps));
    expect(hasObjectTables(sql)).toBe(true);
    sql.run('INSERT INTO a (n, m) VALUES (1, 2)');
    expect(sql.all('SELECT * FROM a')).toEqual([{ n: 1, m: 2 }]);
  });

  it('keep the steps before one that fails', () => {
    const { sql } = nodeSql();
    expect(() => bringObjectUp(sql, [], part(FIRST, ['NOT SQL']))).toThrow();
    bringObjectUp(sql, [], part(FIRST, ['CREATE TABLE b (n INTEGER)']));
    expect(sql.all('SELECT * FROM b')).toEqual([]);
  });

  it('are refused by code that is older than they are, and stay as they were', () => {
    const { sql } = nodeSql();
    bringObjectUp(sql, [], part(FIRST, SECOND));
    expect(() => bringObjectUp(sql, [], part(FIRST))).toThrow(/newer version/u);
    expect(sql.all('SELECT * FROM steps')).toEqual([{ part: 'part', done: 2 }]);
    expect(() => takeSteps(sql, [FIRST], 2, () => undefined)).toThrow(/newer version/u);
  });

  it('refuses an unknown part before changing an earlier part', () => {
    const { sql } = nodeSql();
    bringObjectUp(
      sql,
      [],
      [
        { name: 'first', tables: [FIRST] },
        { name: 'later', tables: [['CREATE TABLE b (n INTEGER)']] },
      ],
    );
    const before = sql.all('SELECT * FROM steps ORDER BY part');
    expect(() => bringObjectUp(sql, [], [{ name: 'first', tables: [FIRST, SECOND] }])).toThrow(
      /newer version/u,
    );
    expect(sql.all('SELECT * FROM steps ORDER BY part')).toEqual(before);
    expect(sql.all('PRAGMA table_info(a)')).toHaveLength(1);
  });

  it('refuses a newer later part before changing an earlier part', () => {
    const { sql } = nodeSql();
    const first = { name: 'first', tables: [FIRST, SECOND] };
    const later = { name: 'later', tables: [['CREATE TABLE b (n INTEGER)']] };
    bringObjectUp(
      sql,
      [],
      [
        { name: first.name, tables: [FIRST] },
        { name: later.name, tables: [...later.tables, ['ALTER TABLE b ADD COLUMN m INTEGER']] },
      ],
    );
    const before = sql.all('SELECT * FROM steps ORDER BY part');
    expect(() => bringObjectUp(sql, [], [first, later])).toThrow(/newer version/u);
    expect(sql.all('SELECT * FROM steps ORDER BY part')).toEqual(before);
    expect(sql.all('PRAGMA table_info(a)')).toHaveLength(1);
  });

  it('are to the letter those of the objects there are, with a column for each list', () => {
    const { sql } = nodeSql();
    bringObjectUp(sql, ['tasks', 'notes'], []);
    expect(
      sql
        .all('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid')
        .map((row) => row['sql']),
    ).toEqual([
      'CREATE TABLE steps (part TEXT PRIMARY KEY, done INTEGER NOT NULL) WITHOUT ROWID',
      'CREATE TABLE core (one INTEGER PRIMARY KEY CHECK (one = 1), rev INTEGER NOT NULL DEFAULT 0, tasks INTEGER NOT NULL DEFAULT 0, notes INTEGER NOT NULL DEFAULT 0)',
      'CREATE TABLE days (day TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, what)) WITHOUT ROWID',
    ]);
  });
});

describe('the counts of a day', () => {
  it('are kept for each name and day, never below nothing, until that day is forgotten', () => {
    const { sql } = nodeSql();
    bringObjectUp(sql, [], []);
    const days = createDayCounts(sql);
    days.add('2026-12-19', 'mails', 3);
    days.add('2026-12-19', 'mails', -1);
    days.add('2026-12-20', 'mails', 1);
    days.add('2026-12-20', 'units', -5);
    const counts = () => ['2026-12-19', '2026-12-20'].map((day) => days.of(day, 'mails'));
    expect(counts()).toEqual([2, 1]);
    expect(days.of('2026-12-20', 'units')).toBe(0);
    days.forget('2026-12-20');
    expect(counts()).toEqual([0, 1]);
  });
});
