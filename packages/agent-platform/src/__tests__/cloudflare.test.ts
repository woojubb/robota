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
import { TEST_KEYRING, deferredWork } from './helpers.js';
import { TEXT_ECHO, textEcho } from './toy.js';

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
    const work = deferredWork();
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
      defer: work.defer,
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
    await work.settled();
    expect(dispatched).toEqual([{ projectId: project.id, runId: 'run-edge-0001' }]);
    expect((await client.events()).events.map((e) => e.type)).toEqual(['run.admitted']);
  });

  it('hands on the delivery a run change starts in a Durable Object, and sends it once', async () => {
    const work = deferredWork();
    const posted: string[] = [];
    const data = createDurableObjectDataHost(fakeDurableStorage(), {
      gatewayTokens: ['gateway-token-0123456789'],
      executorTokens: ['executor-token-0123456789'],
      connectionKeys: TEST_KEYRING,
      webhookFetch: async (_input, init) => {
        const { events } = JSON.parse(String(init?.body)) as { events: { type: string }[] };
        posted.push(...events.map((event) => event.type));
        return new Response(null, { status: 204 });
      },
      defer: work.defer,
    });
    const { id: projectId } = await data.directory.createProject('hooked');
    await data.webhooks.putWebhook(projectId, { url: 'https://receiver.test/' });
    const ref = { projectId, runId: 'run-edge-hook' };
    await data.ledger.admit({ ...ref, capability: TEXT_ECHO, request: {}, requestDigest: 'd' });
    await data.ledger.claim(ref, 'w', 45_000);
    await data.ledger.settle(ref, 'w', { status: 'succeeded' });
    await work.settled();
    expect(posted).toEqual(['run.finished']);
    expect(await data.webhooks.deliverDue()).toBe(0);
    expect(posted).toHaveLength(1);
  });
});
