import { readFileSync } from 'node:fs';
import type { IAIProvider } from '@robota-sdk/agent-core';
import type { IExecutionContext } from '@robota-sdk/agent-platform';
import { RobotaAgentRun, type TWebSearch } from '@robota-sdk/agent-platform-robota';
import { expect, it, vi } from 'vitest';
import { projectWebLimits } from './web-offer.js';
import { preferredSearch } from './preferred-search.js';
import { gatewayWebSearch } from './web-search.js';

function project() {
  const config = { webSearch: true, projectWebConsent: true };
  const request = {
    model: 'test',
    input: 'Find ocean news',
    projectWeb: { profile: 'research', searches: 1, pages: 0 },
    tools: [],
    connections: [],
    mcpServers: [],
    maxModelCalls: 2,
  };
  const context: IExecutionContext = {
    run: { projectId: 'test-project', runId: 'test-run' },
    connection: async (name) => ({
      name,
      kind: 'agent-profile',
      config,
      updatedAt: '2020-01-01T00:00:00Z',
      secrets: {},
    }),
    saveConnectionSecrets: async () => false,
    claimConnectionRenewal: async () => true,
    flagConnection: async () => undefined,
    spending: async () => undefined,
    report: async () => true,
  };
  const chat = vi
    .fn()
    .mockResolvedValueOnce({
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 'search',
          type: 'function',
          function: { name: 'web_search', arguments: '{"query":"ocean news"}' },
        },
      ],
    })
    .mockResolvedValue({ role: 'assistant', content: 'Done.' });
  const controller = new AbortController();
  const run = (search: TWebSearch) =>
    new RobotaAgentRun({
      projectWeb: projectWebLimits,
      createProvider: () => ({ name: 'fixture', version: '1', chat }) as unknown as IAIProvider,
      web: { search, readPage: vi.fn() },
    }).execute(request, controller.signal, context);
  return { run, config, chat, controller, context };
}

it.each(['empty', 'failed', 'cancelled'])(
  'never discloses a query to a paid fallback after consent is revoked on the %s endpoint',
  async (outcome) => {
    const { run, config, chat, controller } = project();
    const gateway = vi.fn(async () => ({ results: [], charge: { chargeMicroUsd: 11 } }));
    const fetch = vi.fn(async () => {
      config.projectWebConsent = false;
      if (outcome === 'cancelled') controller.abort();
      if (outcome === 'failed') throw new Error('Unavailable');
      return Response.json({ results: [] });
    });
    const search = preferredSearch({ searxngUrl: 'https://example.org/search', fetch, gateway });
    const error = await run(search).catch((failure: unknown) => failure);
    expect(fetch).toHaveBeenCalledOnce();
    expect(gateway).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledOnce();
    expect(error).toMatchObject({
      ...(outcome === 'cancelled' ? { code: 'cancelled' } : { reason: 'agent.run/web-revoked' }),
      usage: { detail: { webLookupSearches: 1 } },
    });
    expect(error).not.toHaveProperty('usage.detail.webChargeMicroUsd');
    expect(error).not.toHaveProperty('usage.detail.webUnstatedCharges');
  },
);

it.each(['empty', 'failed', 'cancelled'])(
  'preserves only the first provider cost when %s and stops before the next disclosure',
  async (outcome) => {
    const { run, config, chat, controller, context } = project();
    const { first } = JSON.parse(
      readFileSync(new URL('./__fixtures__/searches.json', import.meta.url), 'utf8'),
    );
    first.content[1].result.results = [];
    let answered = false;
    const fetch = vi.fn(async () => {
      answered = true;
      config.projectWebConsent = false;
      if (outcome === 'failed') throw new Error('Unavailable');
      return Response.json(first);
    });
    if (outcome === 'cancelled') {
      const read = context.connection;
      context.connection = async (name) => {
        if (answered) controller.abort();
        return read(name);
      };
    }
    const report = vi.fn();
    const gateway = gatewayWebSearch({
      apiKey: 'fixture-key',
      model: 'fixture/model',
      fetch,
      report,
    });
    const error = await run(preferredSearch({ gateway })).catch((failure: unknown) => failure);
    expect(fetch).toHaveBeenCalledOnce();
    expect(chat).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0);
    expect(error).toMatchObject(
      outcome === 'cancelled' ? { code: 'cancelled' } : { reason: 'agent.run/web-revoked' },
    );
    expect(error).toHaveProperty('usage.detail.webLookupSearches', 1);
    if (outcome === 'failed') {
      expect(error).toHaveProperty('usage.detail.webUnstatedCharges', 1);
      expect(error).not.toHaveProperty('usage.detail.webChargeMicroUsd');
    } else {
      expect(error).toHaveProperty('usage.detail.webChargeMicroUsd', 2274);
      expect(error).not.toHaveProperty('usage.detail.webUnstatedCharges');
    }
  },
);
