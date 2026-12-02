/**
 * Where the token a person typed for a connector is kept: one owner-only file per connector in an
 * owner-only directory, written atomically and deleted when the connector is disconnected or removed.
 * It is the only place a token lives; a connector record, an API answer and a log never hold one.
 */
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { syncDirectory, writeDurableJson } from './durable-json.js';

const CONNECTOR_ID = /^connector-[a-z0-9-]{1,60}$/;

export interface ITokenStore {
  get(connectorId: string): string | undefined;
  /** The credential generation, for comparison at the tool request handoff. */
  version(connectorId: string): string | undefined;
  set(connectorId: string, token: string): void;
  /** Whether a token is held, without reading it. */
  has(connectorId: string): boolean;
  delete(connectorId: string): boolean;
}

export function createFileTokenStore(directory: string): ITokenStore {
  const created = mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (created !== undefined) syncDirectory(dirname(directory));
  // A directory that already existed keeps no looser mode than the one asked for.
  chmodSync(directory, 0o700);
  const pathOf = (id: string): string => {
    if (!CONNECTOR_ID.test(id)) throw new Error('Invalid connector id');
    return join(directory, `${id}.json`);
  };
  const read = (id: string): { token: string; revision?: string } | undefined => {
    let json: string;
    try {
      json = readFileSync(pathOf(id), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const { token, revision } = JSON.parse(json) as { token?: unknown; revision?: unknown };
    if (typeof token !== 'string' || token === '') return undefined;
    return { token, ...(typeof revision === 'string' && { revision }) };
  };
  const removeTemporaries = (id: string): boolean => {
    const prefix = `${id}.json.`;
    const files = readdirSync(directory).filter(
      (name) => name.startsWith(prefix) && name.endsWith('.tmp'),
    );
    for (const name of files) rmSync(join(directory, name), { force: true });
    return files.length > 0;
  };
  return {
    get: (id) => read(id)?.token,
    version(id) {
      const credential = read(id);
      if (credential === undefined) return undefined;
      return credential.revision ?? createHash('sha256').update(credential.token).digest('hex');
    },
    set(id, token) {
      const path = pathOf(id);
      if (removeTemporaries(id)) syncDirectory(directory);
      writeDurableJson(path, { token, revision: randomUUID() });
    },
    has(id) {
      return existsSync(pathOf(id));
    },
    delete(id) {
      const path = pathOf(id);
      const held = existsSync(path);
      rmSync(path, { force: true });
      removeTemporaries(id);
      syncDirectory(directory);
      return held;
    },
  };
}
