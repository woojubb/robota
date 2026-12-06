import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { HttpDispatcher } from '../adapters/dispatch/http.js';
import {
  createDurableObjectDataHost,
  fetchThrough,
  type IDurableObjectSqlStorage,
} from '../cloudflare/index.js';
import { PlatformClient } from '../client/client.js';
import type { TSqlValue } from '../adapters/storage/sqlite.js';
import { createGatewayHost, httpDataLink } from '../hosts/split.js';
import { textEcho } from './toy.js';

/** A stand-in for a SQLite-backed Durable Object's storage: synchronous SQL, an async rollback-on-throw transaction. */
function fakeDurableStorage(): IDurableObjectSqlStorage {
  const db = new DatabaseSync(':memory:');
  return {
    sql: {
      exec: (query, ...bindings) => ({
        toArray: () =>
          db.prepare(query).all(...(bindings as TSqlValue[])) as Record<string, unknown>[],
      }),
    },
    async transaction(closure) {
      db.exec('SAVEPOINT tx');
      try {
        const result = await closure();
        db.exec('RELEASE tx');
        return result;
      } catch (error) {
        db.exec('ROLLBACK TO tx');
        db.exec('RELEASE tx');
        throw error;
      }
    },
  };
}

describe('Cloudflare bindings', () => {
  it('serves a data host from Durable Object storage to a gateway through a binding', async () => {
    const data = createDurableObjectDataHost(fakeDurableStorage(), {
      gatewayTokens: ['gateway-token-0123456789'],
      executorTokens: ['executor-token-0123456789'],
    });
    const binding = { fetch: (req: Request) => data.fetch(req) };
    const dispatched: unknown[] = [];
    const executor = {
      fetch: async (req: Request) => (
        dispatched.push(await req.json()),
        new Response(null, { status: 202 })
      ),
    };
    const gateway = createGatewayHost({
      data: httpDataLink('http://data-host/', 'gateway-token-0123456789', fetchThrough(binding)),
      dispatcher: new HttpDispatcher(
        'http://executor',
        'dispatch-token-0123456789',
        fetchThrough(executor),
      ),
      capabilities: [{ capability: textEcho, isAvailable: () => true }],
      operatorTokens: ['operator-token-0123456789'],
      sweepOnTraffic: false,
    });
    const client = new PlatformClient({
      baseUrl: 'http://platform.test',
      token: 'operator-token-0123456789',
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        gateway.fetch(new Request(input, init))) as typeof fetch,
    });
    const project = await client.createProject('edge');
    const caller = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const run = await caller.putRun('run-edge-0001', {
      capability: textEcho.id,
      request: { text: 'hi' },
    });
    expect(run.status).toBe('queued');
    expect(dispatched).toEqual([{ projectId: project.id, runId: 'run-edge-0001' }]);
    expect((await client.events()).events.map((e) => e.type)).toEqual(['run.admitted']);
  });
});
