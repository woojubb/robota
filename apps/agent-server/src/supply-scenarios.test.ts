import { readFileSync } from 'node:fs';
import {
  Directory,
  Ledger,
  MemoryStorage,
  priceBook,
  projectLimitsPolicy,
  withReservedCapacity,
  type IExecutionContext,
  type IUsage,
} from '@robota-sdk/agent-platform';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bindings } from './executor.js';
import { hostedResources } from './resource-policy.js';
import { answer, hosted } from './stand-in.js';
import { supply } from './supply.js';
import rates from './supply-rates.json' with { type: 'json' };

const accountId = 'test-owner';
const clock = () => new Date('2027-01-20T11:00:00.000Z');
const capability = 'agent.run@1';

async function fixture(reservationFor?: string) {
  const storage = new MemoryStorage();
  await storage.transaction(async (tx) => {
    await tx.putAccount({
      id: accountId,
      email: 'member@example.org',
      role: 'member',
      status: 'active',
      createdAt: clock().toISOString(),
      sessionVersion: 1,
    });
  });
  const directory = new Directory(storage, clock);
  const project = await directory.createProject('example', undefined, accountId);
  const admission = reservationFor
    ? withReservedCapacity(projectLimitsPolicy, {
        maxActiveRuns: 1,
        select: (id, key) =>
          id === accountId && key === project.id ? rates.limits.prepaidTarget : undefined,
      })
    : projectLimitsPolicy;
  const ledger = new Ledger(storage, { clock, resources: hostedResources, admission });
  const ref = { projectId: project.id, runId: 'example-run' };
  const input = {
    ...ref,
    capability: reservationFor ?? capability,
    request: {},
    requestDigest: 'example-digest',
  };
  await ledger.admit(input);
  const claim = await ledger.claim(ref, 'worker', 60000);
  expect(!!claim?.reserved).toBe(!!reservationFor);
  const context: IExecutionContext = {
    run: ref,
    report: async (batch) => !!(await ledger.progress(ref, 'worker', batch)),
    spending: async (usage) => {
      await ledger.spending(ref, 'worker', usage);
    },
    connection: async () => undefined,
    saveConnectionSecrets: async () => false,
    claimConnectionRenewal: async () => true,
    flagConnection: async () => undefined,
  };
  return {
    ledger,
    context,
    finish: async (usage: IUsage) => {
      const result = { status: 'succeeded' as const, result: { output: 'ok' }, usage };
      await ledger.settle(ref, 'worker', result);
      expect(await ledger.settle(ref, 'worker', result)).toBeUndefined();
      expect((await ledger.admit(input)).created).toBe(false);
      return ledger.statement(accountId, '2027-01');
    },
  };
}

describe('account supply scenarios', () => {
  // Each row models a month of completed work, with one extra main call per paid search.
  // The lower bound adds no tokens. The sensitivity case repeats the entire base prompt and reply.
  it.each([
    [14000, 0, false, 27_682_687_508_000n, 2701],
    [14000, 10, false, 43_082_687_508_000n, 4241],
    [14000, 10, true, 45_384_756_258_800n, 4471],
    [14000, 100, false, 181_682_687_508_000n, 18101],
    [14000, 100, true, 204_703_375_016_000n, 20403],
    [32000, 0, false, 63_274_714_304_000n, 6260],
    [32000, 10, false, 98_474_714_304_000n, 9780],
    [32000, 10, true, 103_736_585_734_400n, 10307],
    [32000, 100, false, 415_274_714_304_000n, 41460],
    [32000, 100, true, 467_893_428_608_000n, 46722],
  ] as const)(
    'quotes %i completions with %i%% paid search and repeated tokens %s',
    async (count, percent, repeat, grossPicoUsd, netCents) => {
      const { finish } = await fixture();
      const paidSearch = (count * percent) / 100;
      const modelCall = count + paidSearch;
      const tokenSets = repeat ? modelCall : count;
      const input = 5366 * tokenSets;
      const output = 900 * tokenSets;
      const quantities = { input, output, modelCall, paidSearch };
      expect(priceBook(supply.catalog).total(quantities)).toBe(grossPicoUsd);
      const statement = await finish({
        status: 'reported',
        units: input + output,
        detail: {
          ...quantities,
          promptTokens: input,
          completionTokens: output,
          modelCalls: modelCall,
          webLookupSearches: paidSearch,
          webSearches: paidSearch,
        },
      });
      expect(statement).toMatchObject({
        liveBilling: false,
        amountDueUsdCents: 0,
        version: supply.catalog.id,
        quote: {
          grossPicoUsd: String(grossPicoUsd),
          netRoundedUsdCents: netCents,
          freeMonthlyUsdCents: 67,
          unverified: 0,
        },
      });
    },
  );

  it('keeps cache rates distinct and applies the long multiplier only to tokens', () => {
    const { total } = priceBook(supply.catalog);
    expect(total({ input: 1 })).toBe(166_667n);
    expect(total({ cacheRead: 1, cacheWrite5m: 1, cacheWrite1h: 1 })).toBe(558_333n);
    expect(total({ longCacheRead: 1, longCacheWrite5m: 1, longCacheWrite1h: 1 })).toBe(2_791_665n);
    expect(total({ modelCall: 1, cacheRead: 100000, output: 1 })).toBe(2_000_533_333n);
    expect(total({ modelCall: 1, longCacheRead: 100000, longInput: 1, longOutput: 1 })).toBe(
      8_671_500_000n,
    );
    expect(
      total({
        paidSearch: 1,
        readPage: 1,
        browserPage: 1,
        scheduledOccurrence: 1,
        acceptedMessage: 1,
      }),
    ).toBe(14_467_000_000n);
  });
});

afterEach(() => vi.unstubAllGlobals());

it('counts one paid result after a fallback, with provider charges isolated from customer units', async () => {
  const { context, finish } = await fixture(capability);
  const config = hosted();
  const { first, second } = JSON.parse(
    readFileSync(new URL('./__fixtures__/searches.json', import.meta.url), 'utf8'),
  );
  first.content[1].result.results = [];
  let searches = 0;
  let models = 0;
  const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith('/language-model'))
      return Response.json(++searches === 1 ? first : second);
    const streamed = answer(
      init,
      ++models === 1 ? { name: 'web_search', arguments: '{"query":"ocean news"}' } : undefined,
    );
    const body = (await streamed.text())
      .replaceAll('gen_01ARZ3NDEKTSV4RRFFQ69G5FAV', 'gen_01ARZ3NDEKTSV4RRFFQ69G5FA' + models)
      .replaceAll(
        '"prompt_tokens":12',
        '"prompt_tokens":12,"prompt_tokens_details":{"cached_tokens":4}',
      );
    return Object.defineProperty(new Response(body, { headers: streamed.headers }), 'url', {
      value: String(url),
    });
  });
  vi.stubGlobal('fetch', fetch);
  const { executor } = bindings(config).find((one) => one.executor.capability === capability)!;
  const peaks: bigint[] = [];
  const record = context.spending;
  context.spending = async (usage) => {
    const maximum = supply.ceiling(usage.detail);
    if (!maximum) throw new Error('Unbounded operation');
    peaks.push(priceBook(supply.catalog).total(maximum));
    await record(usage);
  };
  const request = {
    input: 'Find ocean news',
    model: config.defaultModel,
    tools: [],
    mcpServers: [],
    connections: [],
    maxModelCalls: 2,
    web: { searches: 1, pages: 0 },
  };
  const { usage } = await executor.execute(request as never, new AbortController().signal, context);
  expect(models).toBe(2);
  expect(searches).toBe(2);
  expect(peaks).toContain(10_667_000_000n);
  expect(usage.detail).toMatchObject({
    modelCalls: 2,
    promptTokens: 24,
    completionTokens: 6,
    webLookupSearches: 1,
    chargeMicroUsd: 8141,
    webChargeMicroUsd: 8065,
    modelCall: 2,
    input: 16,
    output: 6,
    cacheRead: 8,
    paidSearch: 1,
  });
  expect(await finish(usage)).toMatchObject({
    liveBilling: false,
    amountDueUsdCents: 0,
    quote: { grossPicoUsd: '11340800006', netRoundedUsdCents: 0, unverified: 0 },
    budget: { grossPicoUsd: '11340800006', reservedPicoUsd: '0' },
  });
});

describe.each(['agent.run@1', 'agent.turn@1'])('reserved %s', (id) => {
  const request = (model: string) => ({
    input: 'hi',
    model,
    tools: [],
    mcpServers: [],
    connections: [],
    maxModelCalls: 1,
  });
  it('reserves the estimated prompt before dispatch and settles its exact receipt once', async () => {
    const { ledger, context, finish } = await fixture(id);
    const holds: bigint[] = [];
    const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      holds.push(BigInt((await ledger.statement(accountId)).budget.reservedPicoUsd));
      return Object.defineProperty(answer(init), 'url', { value: String(url) });
    });
    vi.stubGlobal('fetch', fetch);
    const { executor } = bindings(hosted()).find((one) => one.executor.capability === id)!;
    const { usage } = await executor.execute(
      request(supply.catalog.model) as never,
      new AbortController().signal,
      context,
    );
    expect(holds).toHaveLength(1);
    expect(holds[0]).toBeGreaterThan(337_500_003n);
    expect(await finish(usage)).toMatchObject({
      liveBilling: false,
      amountDueUsdCents: 0,
      quote: { grossPicoUsd: '337500003', unverified: 0 },
      budget: { grossPicoUsd: '337500003', reservedPicoUsd: '0' },
    });
  });

  it('holds an unverifiable provider receipt without adding a model fee', async () => {
    const { context, finish } = await fixture(id);
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      const streamed = answer(init);
      const body = (await streamed.text()).replaceAll('"is_byok":false', '"is_byok":true');
      return Object.defineProperty(new Response(body, { headers: streamed.headers }), 'url', {
        value: String(url),
      });
    });
    const { executor } = bindings(hosted()).find((one) => one.executor.capability === id)!;
    const { usage } = await executor.execute(
      request(supply.catalog.model) as never,
      new AbortController().signal,
      context,
    );
    expect(usage.detail).toMatchObject({ unverifiedCalls: 1, unstatedCharges: 1 });
    expect(usage.detail).not.toHaveProperty('modelCall');
    const statement = await finish(usage);
    expect(statement).toMatchObject({
      liveBilling: false,
      amountDueUsdCents: 0,
      quote: { grossPicoUsd: '0', unverified: 1 },
      budget: { grossPicoUsd: '0' },
    });
    expect(BigInt(statement.budget.reservedPicoUsd)).toBeGreaterThan(0n);
  });

  it('refuses an unsupported model before contacting the provider', async () => {
    const { context } = await fixture(id);
    const fetch = vi.fn(async () => {
      throw new Error('Unexpected dispatch');
    });
    vi.stubGlobal('fetch', fetch);
    const reserve = vi.spyOn(context, 'spending');
    const { executor } = bindings(hosted()).find((one) => one.executor.capability === id)!;
    await expect(
      executor.execute(
        request('unsupported/model') as never,
        new AbortController().signal,
        context,
      ),
    ).rejects.toThrow();
    expect(reserve).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ nextUnbounded: 1 }) }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
