import type { AddressInfo } from 'node:net';

import { createStandaloneHost } from '@robota-sdk/agent-platform';
import { MAX_BODY_BYTES } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import { describe, expect, it } from 'vitest';

import { AGENT_RUN } from '../contract/index.js';
import { fixtureAgentRun } from '../index.js';
import { fakePlatform } from '../testing/index.js';

function submission(bytes: number) {
  const body = {
    capability: AGENT_RUN,
    request: { input: '\u20ac'.repeat(32_768), instructions: '' },
  };
  const remaining = bytes - Buffer.byteLength(JSON.stringify(body));
  body.request.instructions =
    '\u20ac'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
  expect(Buffer.byteLength(JSON.stringify(body))).toBe(bytes);
  return body;
}

async function endpoint(kind: 'node' | 'stand-in', maxBodyBytes?: number) {
  if (kind === 'stand-in') {
    const fake = fakePlatform(maxBodyBytes === undefined ? {} : { maxBodyBytes });
    return { fetch: fake.fetch, base: 'https://example.test', key: 'test', close: () => {} };
  }
  const work: Promise<unknown>[] = [];
  const basePath = maxBodyBytes === undefined ? '' : '/service';
  const host = createStandaloneHost({
    capabilities: [fixtureAgentRun()],
    operatorTokens: ['operator-token-for-tests'],
    defer: (job) => void work.push(job),
    basePath,
    ...(maxBodyBytes === undefined ? {} : { maxBodyBytes }),
  });
  const server = await serveFetch(host.fetch, {
    port: 0,
    bind: '127.0.0.1',
    ...(maxBodyBytes === undefined ? {} : { maxBodyBytes }),
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}`;
  const project = await host.directory.createProject('service');
  const { secret: key } = await host.directory.issueKey(project.id, 'example');
  return {
    base,
    key,
    fetch: async (url: string, init: RequestInit) => {
      const response = await fetch(url, init);
      while (work.length > 0) await Promise.all(work.splice(0));
      return response;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function runAt(host: Awaited<ReturnType<typeof endpoint>>, id: string) {
  return async (method: string, body?: unknown) => {
    const response = await host.fetch(
      `${host.base}/v1/runs/${id}${method === 'POST' ? '/retire' : ''}`,
      {
        method,
        headers: { authorization: `Bearer ${host.key}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    const value = (await response.json()) as {
      error?: { code: string };
      present?: boolean;
      deleted?: number;
    };
    return [response.status, value.error?.code ?? value.present ?? value.deleted];
  };
}

it('treats an occupied id without a stored proof as a conflict', async () => {
  const fake = fakePlatform();
  const id = 'unknown-owner';
  const call = runAt(
    { fetch: fake.fetch, base: 'https://example.test', key: 'test', close: () => {} },
    id,
  );
  const body = { capability: AGENT_RUN, request: { input: 'hello' } };
  expect(await call('PUT', body)).toEqual([202, undefined]);
  const existing = fake.runs.get(id);
  if (!existing) throw new Error('missing run');
  existing.body = 'unavailable';
  expect(await call('PUT', body)).toEqual([409, 'run_conflict']);
  expect(await call('POST', { submission: body })).toEqual([409, 'run_conflict']);
  expect(await call('GET')).toEqual([200, undefined]);
});

describe.each(['node', 'stand-in'] as const)('v1 retirement through %s', (kind) => {
  it.each([undefined, 102_400])(
    'accepts the proof for every allowed body at limit %s',
    async (limit) => {
      const host = await endpoint(kind, limit);
      try {
        const max = limit ?? MAX_BODY_BYTES;
        for (const size of [max - 15, max - 14, max]) {
          const call = runAt(host, `boundary-${size}`);
          const original = submission(size);
          expect(await call('PUT', original)).toEqual([202, undefined]);
          expect(await call('POST', { submission: original })).toEqual([200, true]);
        }
        const call = runAt(host, 'over-budget');
        const oversized = submission(max + 1);
        expect(await call('PUT', oversized)).toEqual([413, 'payload_too_large']);
        expect(await call('POST', { submission: oversized })).toEqual([413, 'payload_too_large']);
        expect(await call('PUT', submission(max))).toEqual([202, undefined]);
      } finally {
        await host.close();
      }
    },
  );

  it('does not spend the submission allowance on a legacy proof', async () => {
    const proof = { legacy: { capability: AGENT_RUN, endUserId: 'user' } };
    const host = await endpoint(kind, Buffer.byteLength(JSON.stringify(proof)) - 1);
    try {
      const call = runAt(host, 'legacy-proof');
      expect(await call('POST', proof)).toEqual([413, 'payload_too_large']);
    } finally {
      await host.close();
    }
  });

  it('refuses invalid defaults before comparing a retry to a valid request', async () => {
    const host = await endpoint(kind);
    try {
      const call = runAt(host, 'null-defaults');
      const body = { capability: AGENT_RUN, request: { input: 'hello' } };
      expect(await call('PUT', body)).toEqual([202, undefined]);
      for (const key of ['tools', 'connections', 'mcpServers', 'maxModelCalls']) {
        const invalid = { ...body, request: { ...body.request, [key]: null } };
        expect(await call('PUT', invalid), key).toEqual([400, 'invalid_request']);
      }
      expect(await call('POST', { submission: body })).toEqual([200, true]);
    } finally {
      await host.close();
    }
  });

  it('only the original submission can retire an accepted normalized retry', async () => {
    const host = await endpoint(kind);
    try {
      const call = runAt(host, 'lost-reply');
      const original = { capability: AGENT_RUN, request: { input: 'hello' } };
      const retry = { ...original, request: { ...original.request, tools: [] } };
      await call('PUT', original);
      expect(await call('PUT', retry)).toEqual([200, undefined]);
      expect(await call('POST', { submission: retry })).toEqual([409, 'run_conflict']);
      expect(await call('GET')).toEqual([200, undefined]);
      const reordered = { request: original.request, capability: AGENT_RUN };
      expect(await call('POST', { submission: reordered })).toEqual([200, true]);
      expect(await call('DELETE')).toEqual([200, 1]);
      expect(await call('POST', { submission: original })).toEqual([200, false]);
      expect(await call('PUT', original)).toEqual([409, 'run_conflict']);
      const absent = runAt(host, 'never-arrived');
      expect(await absent('POST', { submission: original })).toEqual([200, false]);
      expect(await absent('PUT', original)).toEqual([409, 'run_conflict']);
    } finally {
      await host.close();
    }
  });
});
