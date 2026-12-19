import { expect, it } from 'vitest';

import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { createStore } from '../store';
import { START } from './helpers';

/** The tables of signing in as the live store holds them. */
const LIVE = {
  sessions:
    'CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  codes:
    'CREATE TABLE codes (request TEXT PRIMARY KEY, email TEXT NOT NULL, net TEXT NOT NULL, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL)',
  code_days:
    'CREATE TABLE code_days (address TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (address, net, day))',
};

it('makes the tables of signing in as the live store has them', () => {
  const { sql } = nodeSql();
  createStore(sql);
  // The statements come from the kit. One that changes there reaches a live store only through a new
  // version and a migration here.
  for (const [name, statement] of Object.entries(LIVE))
    expect(sql.all('SELECT sql FROM sqlite_master WHERE name = ?', name)[0]?.sql).toBe(statement);
});

it('opens a store written before, with whoever was signed in still signed in', () => {
  const { sql } = nodeSql();
  createStore(sql);
  for (const [name, statement] of Object.entries(LIVE)) {
    sql.run(`DROP TABLE ${name}`);
    sql.run(statement);
  }
  sql.run("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@x.com', 1)");
  sql.run("INSERT INTO sessions VALUES ('s1', 'u1', ?, ?)", START, START + 1_000);
  sql.run("INSERT INTO codes VALUES ('r1', 'a@x.com', 'net', 'h', ?, ?, 0, 0)", START, START + 1);
  const store = createStore(sql);
  expect(store.getSession('s1', START)).toEqual({ userId: 'u1', email: 'a@x.com' });
  expect(store.redeemCode('a@x.com', 'r1', 'h', 's2', 'u2', START)).toEqual({
    kind: 'ok',
    userId: 'u1',
  });
});
