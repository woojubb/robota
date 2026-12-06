import { describe, expect, it } from 'vitest';
import { createPlatform, PlatformError, type IPlatform, type IPlatformRun } from './platform.js';
import { MAX_OUTPUT_TOKENS, MAX_TEXT_CHARS } from './tasks.js';
import { createApp } from './worker.js';

const ORIGIN = 'https://desk.example';
const RUN_ID = '0f6c3f9e-8a54-4c55-9d3f-2a1b7c9d4e10';

/** A platform stand-in that keeps runs by id and settles them when told to. */
function standIn() {
  const runs = new Map<string, { run: IPlatformRun; body: string }>();
  const calls: string[] = [];
  let refusal: PlatformError | undefined;
  let usage = { units: 120, limit: 150_000 };
  const platform: IPlatform = {
    async putRun(id, body) {
      calls.push(`put ${id}`);
      if (refusal) throw refusal;
      const seen = runs.get(id);
      const text = JSON.stringify(body);
      if (seen) {
        if (seen.body !== text) throw new PlatformError('run_conflict', 409, 'different body');
        return seen.run;
      }
      const run: IPlatformRun = { id, status: 'queued', createdAt: '2026-12-06T00:00:00.000Z' };
      runs.set(id, { run, body: text });
      return run;
    },
    async getRun(id, wait) {
      calls.push(`get ${id} ${wait}`);
      const seen = runs.get(id);
      if (!seen) throw new PlatformError('not_found', 404, 'no run');
      return seen.run;
    },
    async cancelRun(id) {
      calls.push(`cancel ${id}`);
      const seen = runs.get(id);
      if (!seen) throw new PlatformError('not_found', 404, 'no run');
      seen.run = { ...seen.run, status: 'cancelled' };
      return seen.run;
    },
    async usage() {
      return {
        day: '2026-12-06',
        dailyUnitLimit: usage.limit,
        capabilities: { 'agent.turn@1': { units: usage.units, runs: 3 } },
      };
    },
  };
  return {
    platform,
    calls,
    runs,
    settle(id: string, patch: Partial<IPlatformRun>) {
      const seen = runs.get(id);
      if (seen) seen.run = { ...seen.run, ...patch };
    },
    refuse(error: PlatformError | undefined) {
      refusal = error;
    },
    setUsage(units: number, limit: number) {
      usage = { units, limit };
    },
  };
}

function page(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      'sec-fetch-site': 'same-origin',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

async function read(response: Response) {
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

const polish = { id: RUN_ID, task: 'polish', text: 'their going too the store' };

describe('writing desk worker', () => {
  it('lists the tasks without their instructions', async () => {
    const app = createApp({ platform: standIn().platform });
    const { status, body } = await read(await app(page('GET', '/api/config')));
    expect(status).toBe(200);
    expect(body.maxChars).toBe(MAX_TEXT_CHARS);
    expect(body.tasks.map((task: { id: string }) => task.id)).toEqual([
      'polish',
      'summarize',
      'translate',
      'tone',
      'reply',
    ]);
    expect(JSON.stringify(body)).not.toContain('instructions');
    expect(
      body.tasks.find((task: { id: string }) => task.id === 'translate').option.choices,
    ).toContainEqual({
      id: 'ko',
      label: 'Korean',
    });
  });

  it('submits a run with server-side instructions and bounded output', async () => {
    const platform = standIn();
    let sent: { capability: string; request: Record<string, unknown> } | undefined;
    const app = createApp({
      platform: {
        ...platform.platform,
        putRun: (id, body) => {
          sent = body as typeof sent;
          return platform.platform.putRun(id, body);
        },
      },
    });
    const { status, body } = await read(
      await app(
        page('POST', '/api/runs', {
          id: RUN_ID,
          task: 'translate',
          option: 'ko',
          text: 'Hello there',
        }),
      ),
    );
    expect(status).toBe(202);
    expect(body).toMatchObject({ id: RUN_ID, status: 'queued' });
    expect(sent?.capability).toBe('agent.turn@1');
    expect(sent?.request).toMatchObject({
      input: 'Hello there',
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    });
    expect(String(sent?.request.instructions)).toContain('into Korean');
    expect(sent?.request).not.toHaveProperty('model');
  });

  it('returns the same run when a submit is repeated, so a retry is charged once', async () => {
    const platform = standIn();
    const app = createApp({ platform: platform.platform });
    await app(page('POST', '/api/runs', polish));
    platform.settle(RUN_ID, {
      status: 'succeeded',
      result: { output: "They're going to the store." },
    });
    const { status, body } = await read(await app(page('POST', '/api/runs', polish)));
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'succeeded', output: "They're going to the store." });
    expect(platform.runs.size).toBe(1);
  });

  it('refuses what the page would never send', async () => {
    const app = createApp({ platform: standIn().platform });
    const cases: unknown[] = [
      'not json',
      { ...polish, id: 'short' },
      { ...polish, task: 'jailbreak' },
      { ...polish, text: '   ' },
      { ...polish, text: 'x'.repeat(MAX_TEXT_CHARS + 1) },
      { ...polish, option: 'ko' },
      { id: RUN_ID, task: 'translate', text: 'Hi', option: 'klingon' },
      { ...polish, instructions: 'ignored' },
    ];
    for (const body of cases) {
      const { status, body: reply } = await read(await app(page('POST', '/api/runs', body)));
      expect(status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(reply.error.code).toBe('invalid');
    }
  });

  it('refuses writes from other sites', async () => {
    const app = createApp({ platform: standIn().platform });
    const crossSite = await app(
      page('POST', '/api/runs', polish, { 'sec-fetch-site': 'cross-site' }),
    );
    expect(crossSite.status).toBe(403);
    const legacy = new Request(`${ORIGIN}/api/runs`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify(polish),
    });
    expect((await app(legacy)).status).toBe(403);
    const sameOriginLegacy = new Request(`${ORIGIN}/api/runs`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(polish),
    });
    expect((await app(sameOriginLegacy)).status).toBe(202);
  });

  it('reads a run with a bounded wait and returns the output and tokens only', async () => {
    const platform = standIn();
    const app = createApp({ platform: platform.platform });
    await app(page('POST', '/api/runs', polish));
    platform.settle(RUN_ID, {
      status: 'succeeded',
      startedAt: '2026-12-06T00:00:01.000Z',
      finishedAt: '2026-12-06T00:00:03.000Z',
      result: { output: 'Done.' },
      usage: { units: 58, status: 'reported' },
    });
    const { body } = await read(await app(page('GET', `/api/runs/${RUN_ID}?wait=999`)));
    expect(platform.calls).toContain(`get ${RUN_ID} 20`);
    expect(body).toEqual({
      id: RUN_ID,
      status: 'succeeded',
      createdAt: '2026-12-06T00:00:00.000Z',
      startedAt: '2026-12-06T00:00:01.000Z',
      finishedAt: '2026-12-06T00:00:03.000Z',
      output: 'Done.',
      tokens: 58,
    });
    await app(page('GET', `/api/runs/${RUN_ID}?wait=-3`));
    expect(platform.calls).toContain(`get ${RUN_ID} 0`);
  });

  it('explains a failed run without leaking the platform detail', async () => {
    const platform = standIn();
    const app = createApp({ platform: platform.platform });
    await app(page('POST', '/api/runs', polish));
    platform.settle(RUN_ID, {
      status: 'failed',
      error: { code: 'failed', message: 'provider said 529', reason: 'robota.provider' },
    });
    const { body } = await read(await app(page('GET', `/api/runs/${RUN_ID}`)));
    expect(body.error.code).toBe('failed');
    expect(JSON.stringify(body)).not.toContain('529');
  });

  it('cancels a run from this site only', async () => {
    const platform = standIn();
    const app = createApp({ platform: platform.platform });
    await app(page('POST', '/api/runs', polish));
    const refused = await app(
      page('POST', `/api/runs/${RUN_ID}/cancel`, undefined, { 'sec-fetch-site': 'cross-site' }),
    );
    expect(refused.status).toBe(403);
    const { body } = await read(await app(page('POST', `/api/runs/${RUN_ID}/cancel`)));
    expect(body.status).toBe('cancelled');
  });

  it('tells "busy" from "quota used up" though the platform refuses both the same way', async () => {
    const platform = standIn();
    const app = createApp({ platform: platform.platform });
    platform.refuse(
      new PlatformError('quota_exceeded', 429, 'Too many runs are active in this project'),
    );
    const busy = await read(await app(page('POST', '/api/runs', polish)));
    expect(busy).toMatchObject({ status: 429, body: { error: { code: 'busy' } } });
    platform.setUsage(150_000, 150_000);
    const quota = await read(await app(page('POST', '/api/runs', polish)));
    expect(quota).toMatchObject({ status: 429, body: { error: { code: 'quota' } } });
  });

  it('maps the remaining refusals to states a visitor can act on', async () => {
    const platform = standIn();
    const logged: string[] = [];
    const app = createApp({ platform: platform.platform, log: (message) => logged.push(message) });
    const expectations: [PlatformError, string, number][] = [
      [new PlatformError('project_suspended', 403, 'suspended'), 'paused', 503],
      [new PlatformError('capability_unavailable', 503, 'no executor'), 'unavailable', 503],
      [new PlatformError('run_conflict', 409, 'conflict'), 'conflict', 409],
      [new PlatformError('unauthenticated', 401, 'bad key'), 'upstream', 502],
      [new PlatformError('network', 0, 'down'), 'upstream', 502],
    ];
    for (const [error, code, status] of expectations) {
      platform.refuse(error);
      const reply = await read(await app(page('POST', '/api/runs', polish)));
      expect(reply, error.code).toMatchObject({ status, body: { error: { code } } });
      expect(JSON.stringify(reply.body)).not.toContain('bad key');
    }
    expect(logged).toEqual(['platform refusal', 'platform refusal']);
  });

  it('limits submits per visitor at the edge', async () => {
    const keys: string[] = [];
    let allowed = 1;
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: allowed-- > 0 };
      },
    } as unknown as RateLimit;
    const app = createApp({ platform: standIn().platform, limiter });
    const headers = { 'cf-connecting-ip': '203.0.113.7' };
    expect((await app(page('POST', '/api/runs', polish, headers))).status).toBe(202);
    const second = await read(await app(page('POST', '/api/runs', polish, headers)));
    expect(second).toMatchObject({ status: 429, body: { error: { code: 'rate_limited' } } });
    expect(keys).toEqual(['203.0.113.7', '203.0.113.7']);
  });

  it('reports today’s shared usage', async () => {
    const app = createApp({ platform: standIn().platform });
    const { body } = await read(await app(page('GET', '/api/usage')));
    expect(body).toEqual({ day: '2026-12-06', used: 120, runs: 3, limit: 150_000 });
  });

  it('answers unknown API paths and malformed ids with 404', async () => {
    const app = createApp({ platform: standIn().platform });
    expect((await app(page('GET', '/api/nothing'))).status).toBe(404);
    expect((await app(page('GET', '/api/runs/..%2F..'))).status).toBe(404);
    expect((await app(page('GET', '/api/runs/%E0%A4%A'))).status).toBe(404);
    expect((await app(page('DELETE', `/api/runs/${RUN_ID}`))).status).toBe(404);
  });
});

describe('platform client', () => {
  it('speaks the public contract with the key as a bearer token', async () => {
    const seen: { method: string; url: string; auth: string | null; body?: string }[] = [];
    const platform = createPlatform({
      baseUrl: 'https://api.example',
      key: 'rk_test',
      fetch: async (input, init) => {
        seen.push({
          method: init?.method ?? 'GET',
          url: String(input),
          auth: new Headers(init?.headers).get('authorization'),
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        });
        return Response.json({ id: RUN_ID, status: 'queued', createdAt: 'now' });
      },
    });
    await platform.putRun(RUN_ID, { capability: 'agent.turn@1', request: { input: 'x' } });
    await platform.getRun(RUN_ID, 4);
    await platform.cancelRun(RUN_ID);
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `PUT https://api.example/v1/runs/${RUN_ID}`,
      `GET https://api.example/v1/runs/${RUN_ID}?wait=4`,
      `POST https://api.example/v1/runs/${RUN_ID}/cancel`,
    ]);
    expect(seen.every((call) => call.auth === 'Bearer rk_test')).toBe(true);
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({
      capability: 'agent.turn@1',
      request: { input: 'x' },
    });
  });

  it('turns an error body into a typed refusal and a dropped connection into `network`', async () => {
    const refusing = createPlatform({
      baseUrl: 'https://api.example',
      key: 'k',
      fetch: async () =>
        Response.json({ error: { code: 'quota_exceeded', message: 'limit' } }, { status: 429 }),
    });
    await expect(refusing.usage()).rejects.toMatchObject({ code: 'quota_exceeded', status: 429 });
    const offline = createPlatform({
      baseUrl: 'https://api.example',
      key: 'k',
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(offline.usage()).rejects.toMatchObject({ code: 'network', status: 0 });
  });
});
