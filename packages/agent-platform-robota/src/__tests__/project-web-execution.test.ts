import type { IExecutionContext } from '@robota-sdk/agent-platform';
import { expect, it, vi } from 'vitest';
import { runAgentSegment, type TModelCall } from '../agent-loop.js';
import { AGENT_PROFILE_KIND, type IAgentRunRunRequest } from '../agent-run.js';
import { RobotaAgentRun } from '../robota-agent-run.js';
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
  const limits = { searches: 1, pages: 2 };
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
    return runAgentSegment(request, context, model, controller.signal, undefined, access, {
      projectWeb: limits,
      forecast: async () => ({ text: 'Sunny', source: { title: 'Forecast', url: page } }),
    });
  };
  return { access, config, context, controller, limits, model, request, run, steps };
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

it.each([
  ['Find https://example.org/archive#marble', 'marble'],
  ['Find https://example.org/private?key=marble', 'marble'],
  ['Search marble@example.org', 'marble'],
  ['My api_key is marble', 'marble'],
  ['My api_key= marble', 'marble'],
  ['My password= marble', 'marble'],
  ['contact marble @ example.org', 'marble'],
  ['contact marble @ example.org', 'example'],
  ['My password= "red marble"', 'marble'],
  ['Token=\nmarble', 'marble'],
  ['API-KEY\uFF1D\u00A0marble', 'marble'],
  ['My session_id= marble', 'marble'],
  ['Contact marble@ example.org', 'example'],
  ['My token is marble', 'marble'],
  ['Please search "marble" on https://example.org/', 'marble'],
  ['Call 202 555 0100 about the order', '555'],
])(
  'keeps a fragment of sensitive or site-specific input out of general search (%s)',
  async (input, query) => {
    const { request, run, access } = example();
    request.input = input;
    await run([search(query)]);
    expect(access.search).not.toHaveBeenCalled();
  },
);

it('allows a public phrase beside a private address without making its fragments searchable', async () => {
  const { request, run, access } = example();
  request.input = 'Find ocean news and contact marble @ example.org';
  await run([search('marble'), search('example'), search('ocean news')]);
  expect(access.search.mock.calls.map(([query]) => query)).toEqual(['ocean news']);
});

it('rejects an invented address and drops a redirect that does not pass the public URL check', async () => {
  const { request, run, access, steps } = example();
  request.input = page;
  access.readPage.mockResolvedValueOnce({
    url: page + '?session=redacted',
    title: 'Private',
    text: 'Personal',
    cut: false,
  });
  await run([read('https://invented.example/'), read(page)]);
  expect(access.readPage.mock.calls.map(([url]) => url.href)).toEqual([page]);
  expect(access.readPage.mock.calls[0]?.[1].browserWithhold).toEqual([]);
  expect(sourcesOf({ steps })).toEqual([]);
  expect(JSON.stringify(steps)).not.toContain('Personal');
});

it('fails queued work when the deployment has stopped offering shared service', async () => {
  const { request, context, controller, access } = example();
  const createProvider = vi.fn((): never => {
    throw new Error('A disabled service must be refused before provider setup');
  });
  const host = new RobotaAgentRun({ createProvider, web: access });
  await expect(host.execute(request, controller.signal, context)).rejects.toMatchObject({
    reason: 'agent.run/web-unsupported',
  });
  expect(createProvider).not.toHaveBeenCalled();
});

it('rejects a pending action when the host lowers the original grant before resumption', async () => {
  const { request, context, run, access, limits, model } = example();
  request.tools = [{ name: 'ask', description: 'Ask', parameters: { type: 'object' } }];
  const pending = await run([{ name: 'ask', args: {} }]);
  context.state = pending.state;
  context.answer = { toolResults: [{ toolCallId: '0', output: 'yes' }] };
  limits.pages = 1;
  model.mockClear();
  await expect(run([search('news')])).rejects.toMatchObject({ reason: 'agent.run/web-revoked' });
  expect(model).not.toHaveBeenCalled();
  expect(access.search).not.toHaveBeenCalled();
});

it('checks a narrower grant before connecting a queued run to MCP', async () => {
  const { request, context, controller, access } = example();
  request.connections = ['catalog'];
  const createProvider = vi.fn((): never => {
    throw new Error('Revocation must be checked before setup');
  });
  const host = new RobotaAgentRun({
    createProvider,
    web: access,
    projectWeb: { searches: 1, pages: 1 },
  });
  await expect(host.execute(request, controller.signal, context)).rejects.toMatchObject({
    reason: 'agent.run/web-revoked',
  });
  expect(createProvider).not.toHaveBeenCalled();
});

it('keeps member weather usage separate from a paid search across a caller pause', async () => {
  const { request, context, run, access } = example();
  request.builtins = { weather: true };
  request.tools = [{ name: 'ask', description: 'Ask', parameters: { type: 'object' } }];
  const forecast = { name: 'weather_forecast', args: { city: 'seoul' } };
  const first = await run([forecast, { name: 'ask', args: {} }]);
  expect(first.usage.detail).toMatchObject({ webSearches: 1 });
  expect(first.usage.detail).not.toHaveProperty('webLookupSearches');
  context.state = first.state;
  context.answer = { toolResults: [{ toolCallId: '1', output: 'yes' }] };
  const second = await run([forecast, forecast, search('news')]);
  expect(second.usage.detail).toMatchObject({ webSearches: 2, webLookupSearches: 1 });
  expect(access.search).toHaveBeenCalledTimes(1);
});

it('rechecks consent after a pending usage reservation and before external IO', async () => {
  const { context, config, run, access } = example();
  context.spending = async (usage) => {
    if (usage.detail.webLookupSearches) config.projectWebConsent = false;
  };
  await expect(run([search('news')])).rejects.toMatchObject({
    reason: 'agent.run/web-revoked',
    usage: { units: 1, detail: { chargeMicroUsd: 2 } },
  });
  expect(access.search).not.toHaveBeenCalled();
});

it('counts an explicitly requested site search once without allowing general search or screenshots', async () => {
  const { request, access, model, run } = example();
  request.input = 'Search "ocean" on ' + page;
  request.projectWeb = { ...grant, browser: true };
  access.browser.mockImplementation(async (url) => ({
    url: url.href,
    title: 'On site',
    text: 'News',
    links: [],
    capture,
    search: { action: 'https://example.org/search', field: 'q' },
  }));
  const siteSearch = { name: 'browser_search', args: {} };
  const done = await run([open], [siteSearch, search('ocean')], [siteSearch]);
  expect(access.search).not.toHaveBeenCalled();
  expect(access.browser.mock.calls.map(([url]) => url.href)).toEqual([
    page,
    'https://example.org/search?q=ocean',
  ]);
  expect(done.usage.detail).toMatchObject({
    webLookupSearches: 1,
    webSearches: 1,
    webPages: 2,
    webBrowserPages: 2,
  });
  for (const [, options] of model.mock.calls) {
    expect(options.tools.map((tool) => tool.name)).not.toContain('web_search');
    expect(options.tools.map((tool) => tool.description).join(' ')).not.toMatch(
      /screenshot|show that view/i,
    );
  }
});

it('cannot send caller headers, private URLs, or site searches with page-only permission', async () => {
  const { request, access, run, config } = example();
  config.webSearch = false;
  const privateUrl = page + '?signature=short';
  request.input = 'Search "ocean" on ' + page;
  request.projectWeb = { ...grant, searches: 0, browser: true };
  const headers = { Authorization: 'private' };
  access.browser.mockResolvedValueOnce({
    url: page,
    title: 'On site',
    text: 'News',
    links: [],
    capture,
    search: { action: 'https://example.org/search', field: 'q' },
  });
  await run(
    [{ name: 'browser_open', args: { url: page, headers } }],
    [open],
    [{ name: 'browser_search', args: {} }, read(privateUrl)],
    [{ name: 'read_page', args: { url: page, headers } }],
  );
  expect(access.search).not.toHaveBeenCalled();
  expect(access.browser.mock.calls.map(([url]) => url.href)).toEqual([page]);
  expect(access.readPage.mock.calls.map(([url]) => url.href)).toEqual([page]);
  expect(JSON.stringify([access.browser.mock.calls, access.readPage.mock.calls])).not.toContain(
    'private',
  );
});

it.each(['KOSPI', '20261219 KOSPI'])(
  'allows the public topic %s beside a compact date',
  async (topic) => {
    const { request, run, access } = example();
    request.input = 'What is the 20261219 KOSPI close?';
    await run([search(topic)]);
    expect(access.search.mock.calls.map(([query]) => query)).toEqual([topic]);
  },
);

it.each([
  ['My password = 20261219', '20261219'],
  ['Contact marble @ example . org', 'org'],
])('keeps private labels and spaced domain fragments protected (%s)', async (input, query) => {
  const { request, run, access } = example();
  request.input = input;
  await run([search(query)]);
  expect(access.search).not.toHaveBeenCalled();
});
