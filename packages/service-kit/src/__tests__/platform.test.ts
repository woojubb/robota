import { describe, expect, it } from 'vitest';

import { PlatformError, createPlatform } from '../platform.js';
import { fakePlatform } from '../testing/index.js';

const body = { capability: 'agent.run@1', request: { input: 'Hello' } };

function client(fetch: typeof globalThis.fetch) {
  return createPlatform({
    baseUrl: 'https://platform.test',
    key: 'key',
    fetch,
    pause: () => Promise.resolve(),
  });
}
const answering = (status: number, error: unknown) =>
  client((() => Promise.resolve(Response.json({ error }, { status }))) as typeof fetch);
const refusalOf = (work: Promise<unknown>): Promise<PlatformError> =>
  work.then(
    () => Promise.reject(new Error('not refused')),
    (error: PlatformError) => error,
  );

describe('a refusal of the platform', () => {
  it('for a limit says which one and when it starts over, as the platform does', async () => {
    const platform = fakePlatform();
    platform.state.refuseQuota = 2;
    platform.state.quota = { reason: 'project-units', resetsAt: '2026-12-20T00:00:00.000Z' };
    const error = await refusalOf(client(platform.fetch).putRun('run-1', body));
    expect(error).toBeInstanceOf(PlatformError);
    expect(error).toMatchObject({
      code: 'quota_exceeded',
      status: 429,
      reason: 'project-units',
      resetsAt: '2026-12-20T00:00:00.000Z',
    });
    platform.state.quota = {};
    const busy = await refusalOf(client(platform.fetch).putRun('run-1', body));
    expect([busy.code, busy.reason, busy.resetsAt]).toEqual([
      'quota_exceeded',
      undefined,
      undefined,
    ]);
  });

  it('takes only words for them, whatever stands in the body', async () => {
    for (const odd of [{ reason: 5, resetsAt: {} }, { resetsAt: null }, {}]) {
      const platform = answering(429, { code: 'quota_exceeded', message: '', ...odd });
      const error = await refusalOf(platform.getRun('run-1', 0));
      expect([error.reason, error.resetsAt]).toEqual([undefined, undefined]);
    }
    const bare = await refusalOf(answering(502, undefined).getRun('run-1', 0));
    expect(bare).toMatchObject({ code: 'internal', status: 502 });
  });

  it('is told apart from a platform that cannot be reached', async () => {
    const platform = fakePlatform();
    platform.state.down = true;
    const error = await refusalOf(client(platform.fetch).getRun('run-1', 0));
    expect(error).toMatchObject({ code: 'network', status: 0 });
    expect(platform.state.requests).toBe(1);
  });
});
