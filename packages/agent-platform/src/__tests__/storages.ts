import { MemoryStorage } from '../adapters/storage/memory.js';
import { createNodeSqliteStorage } from '../node/sqlite.js';
import type { IRecordStorage } from '../application/ports.js';

export const sqliteStorage = (): IRecordStorage => createNodeSqliteStorage(':memory:');

export const STORAGES: [string, () => IRecordStorage][] = [
  ['memory', () => new MemoryStorage()],
  ['sqlite', sqliteStorage],
];
