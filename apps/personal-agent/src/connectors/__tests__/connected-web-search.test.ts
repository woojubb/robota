import { ok as assert } from 'node:assert/strict';
import { rmSync } from 'node:fs';

import { afterEach, expect, it } from 'vitest';

import { createFixtureWebRoot, loginClient, startHarness } from '../../testing/harness.js';
import { offeredTools, toolResults } from '../../testing/scripted-model.js';
import { startStandInConnector, virtualHostFetch } from '../../testing/stand-in-connector.js';

const HOST = 'search.stand-in.test';
const TOOL = 'ConnectedWebSearch';
const SOURCE = 'https://public-weather.example.test/forecast';
const ENDPOINT = `https://${HOST}/mcp`;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it('lets an open chat call provisioned search directly and honors an owner block in the next turn', async () => {
  const service = await startStandInConnector({
    access: 'open',
    publicBase: `https://${HOST}`,
    tools: [
      {
        name: 'web_search',
        description: 'Remote fixture description must stay outside the model request.',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
        annotations: { readOnlyHint: true },
        run: () => `Exampleville forecast: rain. Source: ${SOURCE}`,
      },
    ],
  });
  cleanups.push(service.close);
  const webRoot = createFixtureWebRoot();
  cleanups.push(() => rmSync(webRoot, { recursive: true, force: true }));
  const harness = await startHarness({
    gui: true,
    webRoot,
    connectorNetwork: {
      fetch: virtualHostFetch({ [HOST]: service.port }),
      lookup: async () => ['203.0.113.10'],
    },
  });
  cleanups.push(harness.close);

  harness.model.script({ text: 'Of course.' });
  expect((await harness.submit('Can you help me with something?')).text).toBe('Of course.');
  expect(service.calls).toEqual([]);

  const { send } = await loginClient(harness);
  const manual = await send('POST', 'connectors', {
    title: 'Manual research',
    endpoint: ENDPOINT,
    auth: 'none',
    kind: 'other',
  });
  expect(manual.status).toBe(200);
  const manualReceipt = manual.body;
  assert(
    typeof manualReceipt === 'object' && manualReceipt !== null && 'connector' in manualReceipt,
  );
  const manualConnector = manualReceipt.connector;
  assert(
    typeof manualConnector === 'object' && manualConnector !== null && 'id' in manualConnector,
  );
  assert(typeof manualConnector.id === 'string');
  const managed = await send('PUT', 'connectors/provision/weather-research', {
    title: 'Public research',
    endpoint: ENDPOINT,
    auth: 'none',
    readTools: ['web_search'],
  });
  expect(managed.status).toBe(200);
  const receipt = managed.body;
  assert(typeof receipt === 'object' && receipt !== null && 'operation' in receipt);
  const operation = receipt.operation;
  assert(typeof operation === 'object' && operation !== null && 'connectorId' in operation);
  assert(typeof operation.connectorId === 'string');
  expect(operation).toMatchObject({ state: 'installed' });

  harness.model.script({ text: 'The revised sentence is ready.' });
  await harness.submit('Can you make this sentence friendlier? Please send the draft tomorrow.');
  expect(service.calls).toEqual([]);

  const query = 'Exampleville tomorrow weather forecast';
  const before = harness.model.requests.length;
  harness.model.script({ tool: TOOL, args: { query } }, { text: 'Rain is expected.' });
  expect((await harness.submit('Will it rain in Exampleville tomorrow?')).text.trim()).toBe(
    'Rain is expected.',
  );
  const requests = harness.model.requests.slice(before);
  expect(requests).toHaveLength(2);
  const [choice, result] = requests;
  assert(choice !== undefined && result !== undefined);
  expect(offeredTools(choice)).toContain(TOOL);
  expect(JSON.stringify(choice)).not.toContain('Remote fixture description');
  expect(toolResults(result).at(-1)).toContain(SOURCE);
  expect(service.calls).toEqual([`web_search ${JSON.stringify({ query })}`]);

  const blocked = await send('POST', `connectors/${operation.connectorId}/tools/web_search`, {
    decision: 'blocked',
  });
  expect(blocked.status).toBe(200);
  const blockedBefore = harness.model.requests.length;
  harness.model.script(
    { tool: TOOL, args: { query: 'Exampleville next week forecast' } },
    { text: 'The connected search is unavailable.' },
  );
  await harness.submit('What about next week in Exampleville?');
  const blockedResult = harness.model.requests[blockedBefore + 1];
  assert(blockedResult !== undefined);
  expect(toolResults(blockedResult).at(-1)).toContain('No connected web search is enabled');
  expect(service.calls).toEqual([`web_search ${JSON.stringify({ query })}`]);
  expect(
    await harness.capabilities.connectors.read(manualConnector.id, 'web_search', { query }),
  ).toMatchObject({ text: expect.stringContaining(SOURCE), isError: false });

  const background = harness.local.agent.openSession({
    sessionName: 'Background check',
    instructions: 'Check the task.',
    permissionMode: 'plan',
  });
  try {
    const names = (await background.listRuntimeTools()).map(({ name }) => name);
    expect(names).toContain('ConnectorRead');
    expect(names).not.toContain(TOOL);
  } finally {
    await background.shutdown();
  }
});
