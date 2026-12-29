import { createStandaloneHost, MemoryStorage } from '@robota-sdk/agent-platform';
import { hostedAdmission, hostedLimits } from '../cloudflare/limits.js';
import { bindings } from '../src/executor.js';
import { hostedResources } from '../src/resource-policy.js';
import { answer as modelAnswer, hosted } from '../src/stand-in.js';
import searches from '../src/__fixtures__/searches.json' with { type: 'json' };
import { afterEach, expect, it, vi } from 'vitest';
import rates from '../src/supply-rates.json' with { type: 'json' };
import { qualify } from './qualify-capacity.mjs';

const projectId = 'p_abcdefghijklmnop';
const capability = 'agent.run@1';
const web = { search: { allowed: true, maxPerRun: 1 } };
const breakdown = {
  modelCalls: 2,
  modelCall: 2,
  promptTokens: 10800,
  completionTokens: 1900,
  webLookupSearches: 1,
  paidSearch: 1,
  webChargeMicroUsd: 5000,
  chargeMicroUsd: 7000,
};
const result = {
  type: 'tool_result',
  name: 'web_search',
  id: 'call',
  output: 'untrusted web output',
  sources: [{ url: 'https://example.org/' }],
};
function fixture({
  detail = {},
  allowed = true,
  slots = 6,
  answer = result,
  limit = 0,
  delay = 18000,
  cut = false,
  failed = false,
  billing = false,
} = {}) {
  const usage = { units: 12700, status: 'reported', detail: { ...breakdown, ...detail } };
  const budget = { started: limit, chargeMicroUsd: 0, pending: 0 };
  let starts = 0;
  const send = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    expect(init.redirect).toBe('error');
    if (path === '/v1/pricing') return Response.json({ ...rates, liveBilling: billing });
    if (path === '/v1/project/capabilities')
      return Response.json({
        capabilities: [{ id: capability, available: true, access: { web: allowed ? web : {} } }],
      });
    if (path === '/v1/usage')
      return Response.json({
        projectId,
        day: '2026-12-29',
        dailyUnitLimit: 20000000,
        dailyRunLimit: 2000,
        maxConcurrentRuns: slots,
        account: { dailyRunLimit: 3000, dailyUnitLimit: 30000000, capabilities: {} },
        admitted: { [capability]: { runs: starts, units: starts * usage.units } },
      });
    if (path === '/v1/usage/quote')
      return Response.json({
        projectId,
        version: rates.id,
        month: '2026-12',
        unverified: 0,
        grossPicoUsd: String(14000000000 * starts),
      });
    const id = path.split('/').at(-1);
    if (init.method === 'PUT') {
      starts++;
      return Response.json({ id, projectId, status: 'queued' }, { status: 202 });
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    return Response.json({
      id,
      projectId,
      status: failed ? 'failed' : 'succeeded',
      ...(failed
        ? {
            error: { reason: 'agent.run/model-rate-limit', message: 'private error' },
            usage: undefined,
          }
        : {}),
      startedAt: new Date(Date.now() - delay).toISOString(),
      finishedAt: new Date().toISOString(),
      ...(!failed ? { usage } : {}),
      capability,
      result: { modelCalls: 2, output: 'private output', cut },
      steps: [{ type: 'tool_call', id: 'call', name: 'web_search' }, answer],
    });
  });
  vi.useFakeTimers({ now: new Date('2026-12-29T10:00:00Z') });
  vi.stubGlobal('fetch', send);
  return {
    budget,
    starts: () => starts,
    async measure(mode = 'sample') {
      const report = qualify('test-key', { mode, budget }).catch((error: Error) => error);
      await vi.runAllTimersAsync();
      const result = await report;
      if (result instanceof Error) throw result;
      return result;
    },
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('requires the exact quote-only catalog, peak allocation, search grant and remaining test allowance', async () => {
  for (const input of [{ billing: true }, { slots: 4 }, { allowed: false }, { limit: 17 }]) {
    const probe = fixture(input);
    await expect(probe.measure().catch(() => null)).resolves.toBeNull();
    expect(probe.starts()).toBe(0);
  }
});
it('counts the search once, includes drain time and checks both token rates and admissions', async () => {
  const probe = fixture({ limit: 1 });
  const report = await probe.measure();
  expect(report).toMatchObject({
    qualified: true,
    completed: 44,
    projectedGrossPicoUsd: '582400000000000',
    admitted: 44,
    concurrency: 6,
    chargeMicroUsd: 308000,
    webChargeMicroUsd: 220000,
    monthlyRuns: 41600,
    dailyUnits: 18872200,
  });
  expect(report.elapsedMs).toBeGreaterThanOrEqual(200400);
  expect(report.latencyMs.p95).toBe(18000);
  expect(probe.budget).toEqual({ started: 45, pending: 0, chargeMicroUsd: 308000 });
  expect(JSON.stringify(report)).not.toMatch(
    /test-key|private output|untrusted web output|p_abcdef/,
  );
});
it('allows a single measured calibration without treating it as sustained throughput', async () => {
  const report = await fixture().measure('pilot');
  expect(report).toMatchObject({
    qualified: false,
    completed: 1,
    inputTokens: 10800,
    outputTokens: 1900,
    chargeMicroUsd: 7000,
  });
});
it('stops arrivals at the first failure, drains all in flight and never retries', async () => {
  for (const config of [
    { detail: { webUnstatedCharges: 1 } },
    { detail: { unverifiedCalls: 1 } },
    { answer: { ...result, id: 'different' } },
    { answer: { ...result, sources: [] } },
    { detail: { chargeMicroUsd: 400000 } },
  ]) {
    const probe = fixture(config);
    const report = await probe.measure();
    expect(report.qualified).toBe(false);
    expect(probe.starts()).toBe(6);
    expect(report.failure).toBeDefined();
  }
});
it('fills released slots up to the original schedule without delaying every later arrival', async () => {
  const report = await fixture({ delay: 30000 }).measure();
  expect(report).toMatchObject({
    completed: 44,
    qualified: true,
    concurrency: 6,
    elapsedMs: 240000,
  });
});
it('keeps unreported calls pending and reports only known failure labels', async () => {
  const probe = fixture({ failed: true });
  const report = await probe.measure();
  expect(report).toMatchObject({
    qualified: false,
    failure: 'agent.run/model-rate-limit',
    budget: { pending: 6 },
  });
  expect(JSON.stringify(report)).not.toContain('private error');
});
it('shows truncated replies for calibration and excludes them from qualification', async () => {
  expect(await fixture({ cut: true }).measure()).toMatchObject({
    completed: 44,
    cut: 44,
    qualified: false,
  });
});
it('fails qualification if token throughput is low even when all runs succeeded', async () => {
  const report = await fixture({
    detail: { promptTokens: 12000, completionTokens: 700 },
  }).measure();
  expect(report).toMatchObject({ completed: 44, qualified: false });
});

it('observes the real public run, usage, search and quote contract through a local gateway', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00Z') });
  const storage = new MemoryStorage();
  const owner = 'member';
  await storage.transaction((tx) =>
    tx.putAccount({
      id: owner,
      email: 'member@example.org',
      sessionVersion: 1,
      createdAt: new Date().toISOString(),
      status: 'active',
      role: 'member',
    }),
  );
  let time = Date.now();
  const config = hosted();
  let models = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('https://api.robota.io/v1/'))
      return host.fetch(new Request(url, init));
    if (String(url).endsWith('/language-model')) return Response.json(searches.first);
    const stream = modelAnswer(
      init,
      ++models === 1
        ? { name: 'web_search', arguments: '{"query":"Mercury planet orbit facts"}' }
        : undefined,
    );
    const body = (await stream.text()).replaceAll(
      'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV',
      'gen_01ARZ3NDEKTSV4RRFFQ69G5FA' + models,
    );
    return Object.defineProperty(new Response(body, { headers: stream.headers }), 'url', {
      value: String(url),
    });
  });
  const host = createStandaloneHost({
    storage,
    clock: () => new Date(time++),
    operatorTokens: config.operatorTokens,
    resources: hostedResources,
    admission: hostedAdmission(hostedLimits({}), () => 'peak'),
    capabilities: bindings(config),
  });
  const project = await host.directory.createProject('test', {}, owner);
  await host.directory.putConnection(project.id, 'research', {
    kind: 'agent-profile',
    config: { webSearch: true, projectWebConsent: true },
  });
  const { secret } = await host.directory.issueKey(project.id, 'test');
  expect(secret).toMatch(/^sk_[A-Za-z0-9_-]{43}$/u);
  const report = await qualify(secret, {
    mode: 'pilot',
    budget: { started: 0, chargeMicroUsd: 0, pending: 0 },
  });
  expect(report).toMatchObject({
    completed: 1,
    admitted: 1,
    concurrency: 1,
    modelCalls: 2,
    paidSearches: 1,
    inputTokens: 24,
    outputTokens: 6,
  });
});
