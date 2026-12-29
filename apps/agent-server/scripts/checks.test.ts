import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ExecutionError,
  createStandaloneHost,
  type IStandaloneHostOptions,
} from '@robota-sdk/agent-platform';
import { MAX_BODY_BYTES, RUN_ID_PATTERN } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readConfig } from '../src/config.js';
import { hostedResources } from '../src/resource-policy.js';
import { bindings } from '../src/executor.js';
import { checkAssistant } from './assistant-check.mjs';
import { checkGuide } from './guide-check.mjs';
import { incidentOf, noticesOf, tell } from './incident.mjs';
import { checkBackup, checkDelivered, checkRun } from './run-check.mjs';

const OPERATOR = 'operator-token-0123456789';
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});
const addressOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The hosted server as staging composes it: its own capabilities, answered by the stand-ins. */
async function platform(overrides: Partial<IStandaloneHostOptions> = {}) {
  const host = createStandaloneHost({
    capabilities: bindings(
      readConfig({
        ROBOTA_SERVER_OPERATOR_TOKENS: OPERATOR,
        ROBOTA_SERVER_EXECUTOR: 'fixture',
      }),
    ),
    resources: hostedResources,
    clock: () => new Date('2026-12-31T12:00:00.000Z'),
    operatorTokens: [OPERATOR],
    ...overrides,
  });
  const server = await serveFetch(host.fetch, { port: 0, bind: '127.0.0.1' });
  servers.push(server);
  const project = await host.directory.createProject('check');
  const { secret } = await host.directory.issueKey(project.id, 'check');
  return { host, project, key: secret, api: addressOf(server) };
}

describe('the delivered retirement route', () => {
  afterEach(() => vi.restoreAllMocks());

  it('leaves the regular canary on its existing requests', async () => {
    const { api, key } = await platform();
    const requests = vi.spyOn(globalThis, 'fetch');
    await checkRun(api, key);
    expect(requests.mock.calls.some(([url]) => String(url).endsWith('/retire'))).toBe(false);
  });

  it.each(['staging', 'production'])(
    'checks compact UTF-8 proofs in %s without adding a run or retirement',
    async (environment) => {
      const { api, key, host, project } = await platform();
      const retire = vi.spyOn(host.ledger, 'retire');
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const seen: unknown[] = [];
      const send = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const reply = await send(url, init);
        if (String(url).endsWith('/retire')) {
          expect(url).toBe(`${api}/v1/runs/x/retire`);
          expect(RUN_ID_PATTERN.test('x')).toBe(false);
          expect(init?.method).toBe('POST');
          expect(init?.redirect).toBe('error');
          expect(new Headers(init?.headers).get('authorization') === `Bearer ${key}`).toBe(true);
          const body = String(init?.body);
          expect(body).toBe(JSON.stringify(JSON.parse(body)));
          expect(body.length).toBeLessThan(Buffer.byteLength(body));
          const { error } = await reply.clone().json();
          seen.push([Buffer.byteLength(body), reply.status, error.code]);
        }
        return reply;
      });
      expect(await checkDelivered(environment, api, key)).toBe('a run succeeded');
      expect(seen).toEqual([
        [MAX_BODY_BYTES + 15, 400, 'invalid_request'],
        [MAX_BODY_BYTES + 16, 413, 'payload_too_large'],
      ]);
      expect(retire).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/supply verified.*collection disabled/i),
      );
      const { runs } = await host.ledger.list(project.id, { limit: 10 });
      expect(runs).toMatchObject([{ status: 'succeeded' }]);
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/retirement.*131087.*400.*131088.*413/i),
      );
    },
  );

  it.each([{ currency: 'EUR' }, { model: 'obsolete' }])(
    'rejects a mismatched delivery catalog %j even when collection is disabled',
    async (override) => {
      const { api, key } = await platform();
      const send = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const reply = await send(url, init);
        if (!String(url).endsWith('/v1/pricing')) return reply;
        return Response.json({ ...(await reply.json()), ...override });
      });
      await expect(checkDelivered('staging', api, key)).rejects.toThrow(
        'Expected a quote-only schedule',
      );
    },
  );

  it('keeps upstream failure details out of delivery logs and billing exceptions', async () => {
    const { api, key } = await platform();
    const send = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/retire')) throw new Error('private/model-billing');
      return send(url, init);
    });
    await expect(checkDelivered('production', api, key)).rejects.toThrow(
      new Error('Retirement check failed at 131087 bytes (no HTTP response)'),
    );
  });

  it.each([
    [131_087, 413, 'payload_too_large'],
    [131_087, 400, 'invalid_request'],
    [131_088, 413, 'proxy_refusal'],
  ] as const)(
    'rejects an unrelated response at %i bytes (%i %s) without echoing it',
    async (bytes, status, code) => {
      const { api, key } = await platform();
      const send = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (String(url).endsWith('/retire') && Buffer.byteLength(String(init?.body)) === bytes)
          return Response.json({ error: { code, message: 'private/model-billing' } }, { status });
        return send(url, init);
      });
      await expect(checkDelivered('production', api, key)).rejects.toThrow(
        new Error(`Retirement check failed at ${bytes} bytes (HTTP ${status})`),
      );
    },
  );
});

describe('the check of a run', () => {
  it('has an agent call a tool, answers the call, and reads the answer back from it', async () => {
    const { host, project, key, api } = await platform();
    const waited = await checkRun(api, key);
    expect(waited).toBeGreaterThanOrEqual(0);
    const { runs } = await host.ledger.list(project.id, { limit: 10 });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ capability: 'agent.run@1', status: 'succeeded' });
    const { events } = await host.ledger.readEvents(0, 100);
    expect(events.map((event) => event.type)).toContain('run.answered');
  });

  it('leaves its agent room to think before it answers', async () => {
    const usage = { units: 1, detail: {}, status: 'reported' as const };
    let asked: { maxOutputTokens?: number } | undefined;
    const config = readConfig({
      ROBOTA_SERVER_OPERATOR_TOKENS: OPERATOR,
      ROBOTA_SERVER_EXECUTOR: 'fixture',
    });
    const { key, api } = await platform({
      capabilities: [
        {
          capability: bindings(config)[0]!.capability,
          executor: {
            capability: 'agent.run@1',
            isAvailable: () => true,
            execute: async (request: never) => {
              asked = request;
              return { result: { output: 'done', modelCalls: 1 }, usage };
            },
          },
        },
      ],
    });
    await checkRun(api, key).catch(() => undefined);
    expect(asked).toBeDefined();
    expect(asked?.maxOutputTokens ?? 2_000).toBeGreaterThanOrEqual(2_000);
  });

  it('fails when the agent answers without its tool', async () => {
    const [run] = bindings(
      readConfig({
        ROBOTA_SERVER_OPERATOR_TOKENS: OPERATOR,
        ROBOTA_SERVER_EXECUTOR: 'fixture',
      }),
    );
    const usage = { units: 1, detail: {}, status: 'reported' as const };
    const { key, api } = await platform({
      capabilities: [
        {
          capability: run!.capability,
          executor: {
            capability: 'agent.run@1',
            isAvailable: () => true,
            execute: async () => ({ result: { output: 'done', modelCalls: 1 }, usage }),
          },
        },
      ],
    });
    await expect(checkRun(api, key)).rejects.toThrow(/without calling its tool/);
  });

  /** A server whose agent always fails with this reason. */
  async function failing(reason: string) {
    const config = readConfig({
      ROBOTA_SERVER_OPERATOR_TOKENS: OPERATOR,
      ROBOTA_SERVER_EXECUTOR: 'fixture',
    });
    return platform({
      capabilities: [
        {
          capability: bindings(config)[0]!.capability,
          executor: {
            capability: 'agent.run@1',
            isAvailable: () => true,
            execute: async () => {
              throw new ExecutionError('failed', 'The model call failed', { reason });
            },
          },
        },
      ],
    });
  }

  it('lets a delivery to production stand when only the provider budget is spent, and says it loudly', async () => {
    const { api, key } = await failing('agent.run/model-billing');
    const warning = await checkDelivered('production', api, key);
    expect(warning).toMatch(/^::warning .*budget/);
    expect(warning).toContain('until the operator ends the cause at the provider');
    await expect(checkDelivered('staging', api, key)).rejects.toThrow(/model-billing/);
    await expect(checkDelivered('production', api, key, { requireRun: true })).rejects.toThrow(
      /model-billing/,
    );
    const broken = await failing('agent.run/model-network');
    await expect(checkDelivered('production', broken.api, broken.key)).rejects.toThrow(
      /model-network/,
    );
    const well = await platform();
    expect(await checkDelivered('production', well.api, well.key)).toBe('a run succeeded');
  });

  it('names a failed run and its numeric allowance without exposing its failure message', async () => {
    const { api, key } = await failing('agent.run/unit-limit');
    const error = await checkRun(api, key).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /the run ended failed: agent\.run\/unit-limit; id check-[a-z0-9]+; run usage \d+ \((reported|unknown)\); project units \d+\/\d+/u,
    );
    expect((error as Error).message).not.toContain('The model call failed');
  });

  it('never repeats arbitrary token-shaped executor detail in the incident', async () => {
    const { api, key } = await failing('sk_test_abc123');
    const error = await checkRun(api, key).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/the run ended failed: unknown; id check-/u);
    expect((error as Error).message).not.toContain('sk_test_abc123');
  });

  it('keeps the run failure when the extra usage read is unavailable', async () => {
    const { api, key } = await failing('agent.run/unit-limit');
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/v1/usage'))
        return Promise.reject(new Error('usage unavailable'));
      return originalFetch(input, init);
    });
    try {
      await expect(checkRun(api, key)).rejects.toThrow(
        /the run ended failed: agent\.run\/unit-limit;.*project usage unavailable/u,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads how much of its room a backup takes, with no operating power', async () => {
    const { api, key } = await platform({ connectionKeys: `k1:${btoa('a'.repeat(32))}` });
    const part = await checkBackup(api, key);
    expect(part).toBeGreaterThan(0);
    expect(part).toBeLessThan(0.1);
  });
});

/** What the service answers for a moment while it adopts a delivery. */
const DOWN = { error: { code: 'unavailable' } };

/** The service on top, as a visitor's browser meets it. */
async function desk(answers: {
  page?: string;
  said?: [number, unknown];
  turns?: unknown[];
}): Promise<{ site: string; asked: { method?: string; url?: string; origin?: string }[] }> {
  const asked: { method?: string; url?: string; origin?: string }[] = [];
  const turns = [...(answers.turns ?? [])];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    request.resume().on('end', () => {
      asked.push({ method: request.method, url: request.url, origin: request.headers.origin });
      if (request.url === '/')
        return void response.end(
          answers.page ?? '<meta name="desk-guide" content="ko:k1 en:e1" />',
        );
      const [status, body] =
        request.method === 'POST'
          ? (answers.said ?? [200, { id: 't1', status: 'working' }])
          : [turns[0] === DOWN ? 503 : 200, turns.shift()];
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { site: addressOf(server), asked };
}

describe('the check of the service on top', () => {
  it('asks its guide agent a question as a visitor does, and waits for the answer', async () => {
    const { site, asked } = await desk({
      turns: [
        { id: 't1', status: 'working' },
        { id: 't1', status: 'done', reply: 'Hello' },
      ],
    });
    expect(await checkGuide(site)).toBe('answered');
    expect(asked[1]).toEqual({ method: 'POST', url: '/api/public/e1/messages', origin: site });
    expect(asked.at(-1)?.url).toBe('/api/turns/t1?wait=20');
  });

  it('reads the answer again when the service has an error of a moment', async () => {
    const { site, asked } = await desk({
      turns: [DOWN, { id: 't1', status: 'done', reply: 'Hello' }],
    });
    expect(await checkGuide(site)).toBe('answered');
    expect(asked.slice(-2).map((read) => read.url)).toEqual(Array(2).fill('/api/turns/t1?wait=20'));
  });

  it('takes a refusal for want of room as the service working, and says so', async () => {
    const { site } = await desk({ said: [429, { error: { code: 'service_daily_limit' } }] });
    expect(await checkGuide(site)).toBe('service_daily_limit');
    const visitor = await desk({ said: [429, { error: { code: 'visitor_daily_limit' } }] });
    expect(await checkGuide(visitor.site)).toBe('visitor_daily_limit');
    // The day can also end while the question is being answered.
    const during = await desk({
      turns: [{ id: 't1', status: 'failed', error: 'service_daily_limit' }],
    });
    expect(await checkGuide(during.site)).toBe('service_daily_limit');
  });

  it('fails on any other refusal, an unanswered question, and a page that names no guide', async () => {
    const refused = await desk({ said: [500, { error: { code: 'internal' } }] });
    await expect(checkGuide(refused.site)).rejects.toThrow(/internal/);
    const failed = await desk({ turns: [{ id: 't1', status: 'failed', error: 'model' }] });
    await expect(checkGuide(failed.site)).rejects.toThrow(/ended failed model/);
    const none = await desk({ page: '<html></html>' });
    await expect(checkGuide(none.site)).rejects.toThrow(/guide/);
  });
});

describe('the check of the assistant', () => {
  /** The assistant's health route, which gives these answers in turn, the last one again and again. */
  async function assistant(...answers: [number, unknown][]) {
    const asked: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      asked.push(request.url);
      const [status, body] = answers[Math.min(asked.length, answers.length) - 1] ?? [500, ''];
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return { site: addressOf(server), asked };
  }
  const check = (site: string) => checkAssistant(site, { every: 1 });

  it('is content when it is well and nobody waits', async () => {
    const { site, asked } = await assistant([200, { ok: true, schema: 8, late: 0 }]);
    expect(await check(site)).toMatch(/nobody waits/);
    expect(asked).toEqual(['/api/health']);
  });

  it('says how many people wait for something overdue', async () => {
    const one = await assistant([200, { ok: true, schema: 8, late: 1 }]);
    await expect(check(one.site)).rejects.toThrow(/^1 person waits for something .* overdue/);
    const more = await assistant([200, { ok: true, schema: 8, late: 3 }]);
    await expect(check(more.site)).rejects.toThrow(/^3 people wait for something .* overdue/);
  });

  it('asks on through an error of a moment, and then says that it is not well', async () => {
    const adopting = await assistant([503, {}], [200, { ok: true, schema: 8, late: 0 }]);
    expect(await check(adopting.site)).toMatch(/nobody waits/);
    const down = await assistant([503, { error: { code: 'unavailable' } }]);
    await expect(check(down.site)).rejects.toThrow(/not well.*503/);
    servers.pop()?.close();
    await expect(check(down.site)).rejects.toThrow(/not well.*no answer/);
  });

  it('notices when another service has its address', async () => {
    const { site } = await assistant([200, { ok: true, schema: 6 }]);
    await expect(check(site)).rejects.toThrow(/another service answers at its address/);
  });

  it('is told like the other failures', () => {
    const error = new Error('3 people wait for something that is overdue');
    expect(incidentOf([{ what: 'The check of the assistant Desk', error }])).toBe(
      'The check of the assistant Desk failed: 3 people wait for something that is overdue',
    );
  });
});

describe('what an incident says', () => {
  it('names a spent or refused provider account apart from every other failure', () => {
    const spent = incidentOf([
      { what: 'The canary run', error: new Error('the run ended failed: agent.run/model-billing') },
      { what: 'The guide agent', error: new Error('its turn ended failed unavailable') },
    ]);
    expect(spent).toMatch(/budget at the model provider is spent/);
    expect(spent).toContain('until the operator ends the cause at the provider');
    expect(spent).toContain('agent.run/model-billing');
    expect(spent).toContain('The guide agent');
    const refused = incidentOf([
      { what: 'The canary run', error: new Error('ended failed: agent.run/model-authentication') },
    ]);
    expect(refused).toMatch(/refused its key/);
    const other = incidentOf([
      { what: 'The canary run', error: new Error('ended failed: agent.run/model-network') },
    ]);
    expect(other).not.toMatch(/budget|key/);
    expect(incidentOf([])).toBeUndefined();
  });

  it('says in its own words that nobody is answered while the service on top is paused', () => {
    for (const message of ['it refused: 503 paused', 'its turn ended failed paused'])
      expect(incidentOf([{ what: 'The guide agent', error: new Error(message) }])).toMatch(
        /nobody gets an answer.*budget.*key/s,
      );
  });

  it('gives notice of a spent day and of a backup that runs out of room', () => {
    expect(noticesOf({ guide: 'answered', backup: 0.5 })).toEqual([]);
    expect(noticesOf({ guide: 'visitor_daily_limit', backup: undefined })).toEqual([]);
    const [day, backup] = noticesOf({ guide: 'service_daily_limit', backup: 0.85 });
    expect(day).toMatch(/used up its whole day/);
    expect(backup).toMatch(/85 %/);
    expect(noticesOf({ guide: 'answered', backup: 1.2 })[0]).toMatch(/can no longer be exported/);
  });

  it('tells a failure every time and a notice once a day', async () => {
    const env = {
      GITHUB_TOKEN: 't',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_SERVER_URL: 'https://code.example',
      GITHUB_RUN_ID: '7',
      INCIDENTS_ISSUE: '5',
    };
    const comments: { body: string }[] = [];
    const listed: string[] = [];
    const github = (async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        listed.push(url);
        return Response.json(comments);
      }
      comments.push(JSON.parse(String(init.body)) as { body: string });
      return Response.json({}, { status: 201 });
    }) as typeof fetch;
    const failure = { what: 'The canary run', error: new Error('it broke') };
    const notice = 'Robota Front Desk used up its whole day.';
    const now = new Date('2026-12-19T15:17:00.000Z');
    await tell({ failures: [], notices: [notice] }, env, { fetch: github, now });
    await tell({ failures: [], notices: [notice] }, env, { fetch: github, now });
    expect(comments).toHaveLength(1);
    expect(listed[0]).toContain('since=2026-12-19T00:00:00.000Z');
    await tell({ failures: [failure], notices: [notice] }, env, { fetch: github, now });
    await tell({ failures: [failure], notices: [] }, env, { fetch: github, now });
    expect(comments).toHaveLength(3);
    expect(comments[1]?.body).toContain('it broke');
    expect(comments[1]?.body).not.toContain(notice);
    await tell({ failures: [], notices: [] }, env, { fetch: github, now });
    expect(comments).toHaveLength(3);
  });
});
