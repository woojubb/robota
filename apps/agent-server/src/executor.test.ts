import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { readConfig, type IServerConfig } from './config.js';
import { bindings } from './executor.js';
import { webOffer } from './web-offer.js';
import { answer, env, hosted } from './stand-in.js';

const { query, first } = JSON.parse(
  readFileSync(new URL('./__fixtures__/searches.json', import.meta.url), 'utf8'),
);

/** Runs an agent that may look things up once, and keeps the steps it reports. */
async function run(config: IServerConfig, input: string) {
  const steps: { type: string; name?: string }[] = [];
  const { executor } = bindings(config).find((one) => one.executor.capability === 'agent.run@1')!;
  const request = {
    input,
    model: config.defaultModel,
    tools: [],
    mcpServers: [],
    connections: [],
    maxModelCalls: 3,
    web: { searches: 1, pages: 1 },
  };
  const outcome = await executor
    .execute(request as never, new AbortController().signal, {
      report: async (reported: typeof steps) => Boolean(steps.push(...reported)),
      spending: async () => undefined,
    } as never)
    .catch((error: unknown) => error as never);
  return { outcome, steps };
}

describe('looking things up from the executor', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('searches with the settings the hosted server has, and adds its charge to the run', async () => {
    const asked: { url: string; body: any }[] = [];
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      asked.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      if (String(url).endsWith('/language-model')) return Response.json(first);
      const call = { name: 'web_search', arguments: JSON.stringify({ query }) };
      // A charge counts only from the address that was called, which a made-up response does not carry.
      return Object.defineProperty(answer(init, asked.length === 1 ? call : undefined), 'url', {
        value: String(url),
      });
    });
    const { outcome, steps } = await run(hosted(), 'What is on?');

    expect(outcome).toMatchObject({ result: { output: 'ok' } });
    expect(asked).toHaveLength(3);
    // The company that may answer people is the only one that may pass their query on.
    expect(asked[1]?.body.providerOptions).toEqual(asked[0]?.body.providerOptions);
    const [found] = first.content[1].result.results;
    expect(JSON.stringify(asked[2]?.body)).toContain(found.excerpts[0]);
    expect(steps).toContainEqual(
      expect.objectContaining({
        type: 'tool_result',
        sources: expect.arrayContaining([{ title: found.title, url: found.url }]),
      }),
    );
    // Two model calls and the search; what the search read and wrote is no unit of the project.
    expect(outcome.usage).toEqual({
      units: 30,
      detail: {
        modelCalls: 2,
        modelCall: 2,
        input: 24,
        output: 6,
        paidSearch: 1,
        promptTokens: 24,
        webLookupSearches: 1,
        webChargeMicroUsd: 2_274,
        completionTokens: 6,
        webSearches: 1,
        chargeMicroUsd: 38 + 2_274 + 38,
      },
      status: 'reported',
    });
  });

  it('ignores a legacy subscription key and permits an independent SearXNG endpoint', () => {
    const legacy = { ...env, ROBOTA_SERVER_BRAVE_SEARCH_KEY: 'fixture-subscription-key' };
    const config = readConfig(legacy);
    expect(JSON.stringify(config)).not.toContain('fixture-subscription-key');
    expect(webOffer(config)).toEqual({});
    expect(
      webOffer(readConfig({ ...legacy, ROBOTA_SERVER_SEARXNG_URL: 'https://search.example.org' })),
    ).toEqual({
      web: 'operator-projects',
    });
  });

  it('requires host opt-in as well as a configured service for ordinary projects', () => {
    const opted = { ...env, ROBOTA_SERVER_PROJECT_WEB: '1' };
    expect(webOffer(readConfig(opted))).toEqual({});
    expect(
      webOffer(readConfig({ ...opted, ROBOTA_SERVER_SEARXNG_URL: 'https://search.example.org' })),
    ).toMatchObject({ web: 'operator-projects', projectWeb: { searches: 1, pages: 2 } });
  });

  it.each(['staging', 'production'] as const)(
    'offers project owners a choice of web tools in %s',
    (environment) => {
      expect(webOffer(hosted(environment))).toMatchObject({
        web: 'operator-projects',
        projectWeb: { searches: 1, pages: 2 },
      });
    },
  );

  it('cannot when nothing is set to search, and calls no model for it', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const { outcome } = await run(readConfig(env), 'What is on?');
    expect(outcome).toMatchObject({ reason: 'agent.run/web-unsupported' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('answers from made-up results on staging, and asks nobody', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const { outcome, steps } = await run(hosted('staging'), '[fixture:search] what is on');
    expect(outcome).toMatchObject({ usage: { detail: { webSearches: 1, webPages: 1 } } });
    const called = steps.filter((step) => step.type === 'tool_call').map(({ name }) => name);
    expect(called).toEqual(['web_search', 'read_page']);
    expect(fetched).not.toHaveBeenCalled();
  });
});
