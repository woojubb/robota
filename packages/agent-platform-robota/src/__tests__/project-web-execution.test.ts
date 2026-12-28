import type { IExecutionContext } from '@robota-sdk/agent-platform';
import { expect, it, vi } from 'vitest';
import { runAgentSegment, type TModelCall } from '../agent-loop.js';
import { AGENT_PROFILE_KIND, type IAgentRunRunRequest } from '../agent-run.js';
import { sourcesOf } from '../contract/read.js';
import { WebSearchError, type IWebAccess } from '../web-access.js';
import { capture } from './__fixtures__/browser-capture.js';

const page = 'https://example.org/news';
const grant = { profile: 'research', searches: 1, pages: 2 };
const search = (query: string) => ({ name: 'web_search', args: { query } });
const read = (url: string) => ({ name: 'read_page', args: { url } });
const open = { name: 'browser_open', args: { url: page } };

function example() {
  const controller = new AbortController();
  const config = { projectWebConsent: true, webSearch: true, readPage: true, webBrowser: true };
  const steps: unknown[] = [];
  const context: IExecutionContext = {
    run: { projectId: 'project-example', runId: 'run-example' },
    connection: async (name) =>
      name === grant.profile
        ? {
            name,
            kind: AGENT_PROFILE_KIND,
            config,
            updatedAt: '2020-01-01T00:00:00Z',
            secrets: {},
          }
        : undefined,
    saveConnectionSecrets: async () => false,
    claimConnectionRenewal: async () => true,
    flagConnection: async () => undefined,
    spending: async () => undefined,
    report: async (batch) => {
      steps.push(...batch);
      return true;
    },
  };
  const request: IAgentRunRunRequest = {
    model: 'local',
    input: 'Find ocean news',
    tools: [],
    connections: [],
    mcpServers: [],
    projectWeb: { ...grant },
    maxModelCalls: 6,
  };
  const access = {
    search: vi.fn<IWebAccess['search']>(async () => ({
      results: [page, page + '?token=private', 'https://localhost/private'].map((url) => ({
        title: 'Ocean news',
        url,
        text: 'The tide is high.',
      })),
      charge: { chargeMicroUsd: 4, unstatedCharges: 1 },
    })),
    readPage: vi.fn<IWebAccess['readPage']>(async (url) => ({
      url: url.href,
      title: 'News',
      text: 'The sea is blue.',
      cut: false,
    })),
    browser: vi.fn<NonNullable<IWebAccess['browser']>>(async () => ({
      url: page,
      title: 'News',
      text: 'Public facts',
      links: [],
      capture,
    })),
  };
  const model = vi.fn<TModelCall>();
  const run = (...rounds: { name: string; args: object }[][]) => {
    model.mockImplementation(async () => {
      const calls = rounds.shift() ?? [];
      return {
        content: calls.length ? null : 'See https://invented.example/',
        usage: { units: 1, detail: { chargeMicroUsd: 2 }, status: 'reported' },
        toolCalls: calls.map(({ name, args }, i) => ({
          name,
          id: String(i),
          arguments: JSON.stringify(args),
        })),
      };
    });
    return runAgentSegment(request, context, model, controller.signal, undefined, access);
  };
  return { access, config, context, controller, model, request, run, steps };
}

it('checks the saved grant before the first model call and again before sending a query', async () => {
  const queued = example();
  queued.config.projectWebConsent = false;
  await expect(queued.run()).rejects.toMatchObject({ reason: 'agent.run/web-revoked' });
  expect(queued.model).not.toHaveBeenCalled();
  const active = example();
  active.context.report = async () => {
    active.config.webSearch = false;
    return true;
  };
  await expect(active.run([search('ocean')])).rejects.toMatchObject({
    reason: 'agent.run/web-revoked',
  });
  expect(active.access.search).not.toHaveBeenCalled();
});

it('refuses private, fabricated and history-only queries and URLs without consuming permission', async () => {
  const { request, access, run, steps } = example();
  request.input = 'Find ocean news excluding Acorn. https://example.org/private?api_key=saved';
  request.history = [{ role: 'user', content: 'Rivers https://example.org/history' }];
  request.projectWeb = { ...grant, withhold: ['Acorn'] };
  const done = await run(
    [
      search('Rivers'),
      search('Acorn'),
      search('ocean secret'),
      search('cean'),
      search('Ocean news'),
    ],
    [
      read('https://example.org/history'),
      read('https://example.org/private?api_key=saved'),
      read(page),
    ],
  );
  expect(access.search.mock.calls.map(([query]) => query)).toEqual(['ocean news']);
  expect(access.readPage.mock.calls.map(([url]) => url.href)).toEqual([page]);
  expect(access.readPage.mock.calls[0]?.[1].browserWithhold).toEqual(['Acorn']);
  expect(sourcesOf({ steps })).toEqual([{ title: 'News', url: page }]);
  expect(done.usage.detail).toMatchObject({
    webLookupSearches: 1,
    webSearches: 1,
    webPages: 1,
    chargeMicroUsd: 10,
    webChargeMicroUsd: 4,
    webUnstatedCharges: 1,
    unstatedCharges: 1,
  });
});

it('keeps unavailable costs explicit even when search fails', async () => {
  const { run, access } = example();
  access.search.mockRejectedValueOnce(new WebSearchError('unavailable', { unstatedCharges: 1 }));
  const result = await run([search('ocean')]);
  expect(result.usage.detail).toMatchObject({ webLookupSearches: 1, webUnstatedCharges: 1 });
  expect(result.usage.detail).not.toHaveProperty('webChargeMicroUsd');
});

it('binds the search budget to the entire run and checks page consent on resume', async () => {
  const { run, request, context, access, config } = example();
  request.tools = [{ name: 'ask', description: 'Ask', parameters: { type: 'object' } }];
  const paused = await run([search('ocean'), { name: 'ask', args: {} }]);
  expect(paused).toHaveProperty('action');
  context.state = paused.state;
  context.answer = { toolResults: [{ toolCallId: '1', output: 'yes' }] };
  config.readPage = false;
  await expect(run([read(page)])).rejects.toMatchObject({ reason: 'agent.run/web-revoked' });
  expect(access.readPage).not.toHaveBeenCalled();
  config.readPage = true;
  await run([search('news'), read(page)]);
  expect(access.search).toHaveBeenCalledTimes(1);
  expect(access.readPage).toHaveBeenCalledTimes(1);
});

it('shares two page reads with the isolated browser and gives no images or clicks to the model', async () => {
  const { request, model, access, run, steps } = example();
  request.input = page;
  request.projectWeb = { ...grant, browser: true };
  const result = await run([open], [read(page)], [open]);
  expect(access.browser).toHaveBeenCalledTimes(1);
  expect(access.browser.mock.calls[0]?.[1].interactive).toBeUndefined();
  expect(access.readPage).toHaveBeenCalledTimes(1);
  expect(result.usage.detail).toMatchObject({ webBrowserPages: 1, webPages: 2 });
  expect(JSON.stringify(steps)).not.toContain(capture.jpeg);
  for (const [, options] of model.mock.calls) {
    expect(options.observation).toBeUndefined();
    expect(options.tools.map((tool) => tool.name)).not.toContain('browser_click');
  }
});

it('does not call a page reader when cancelled during a permission check', async () => {
  const { request, run, context, controller, access } = example();
  request.input = page;
  const load = context.connection;
  context.report = async () => {
    context.connection = async (name) => {
      controller.abort();
      return load(name);
    };
    return true;
  };
  await expect(run([read(page)])).rejects.toMatchObject({ code: 'cancelled' });
  expect(access.readPage).not.toHaveBeenCalled();
});
