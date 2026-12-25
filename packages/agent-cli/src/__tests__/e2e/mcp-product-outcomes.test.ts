import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createNodeHostSessionStore } from '@robota-sdk/agent-framework/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createTestBinaryEnvironment,
  createTestProductRuntime,
} from '../helpers/product-runtime.js';
import { fromSource } from '../helpers/source-run.js';
import { makeCanonicalTempDir } from '../helpers/temporary-directory.js';
import { removeTestHome, startTestHomeBroker } from '../helpers/test-home.js';
import {
  respond,
  wireReceipts,
  type Step,
  type WireRequest,
} from '../helpers/provider-wire-fixture.js';
import { NO_REQUEST_TIMEOUT } from '../helpers/start-deadline.js';

const fixtureDirectory = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const host = join(fixtureDirectory, 'mcp-bidirectional-host.ts');

interface IChain {
  readonly steps: Step[];
  readonly statePath: string;
  readonly failAt?: number;
  readonly failureMode: 'declared' | 'connection-loss';
  /** The values the external server was asked to persist. */
  readonly calls: string[];
}

/** Marks a prompt, and every value its chain sends out, with the chain they belong to. */
const marker = (key: string): string => `outcome-chain:${key}:`;
const MARKER = /outcome-chain:([a-z0-9-]+):/u;

/**
 * One product process serves every chain in this file. Its stand-ins answer from the request alone,
 * so no chain's replies depend on which chains ran before it.
 */
const root = makeCanonicalTempDir('product-outcome-');
const home = join(root, 'home');
const chains = new Map<string, IChain>();

/** The next reply of the chain that the latest marked prompt opened. */
function nextStep(wire: WireRequest): { round: number; step?: Step } {
  // Tool results travel in user messages too, and repeat the values; a prompt carries none.
  const opened = wire.messages.findLastIndex((message, index) => {
    if (message.role !== 'user') return false;
    if (wireReceipts('anthropic', { messages: [wire.messages[index]!] }).length > 0) return false;
    return MARKER.test(JSON.stringify(message.content));
  });
  const key = JSON.stringify(wire.messages[opened]?.content).match(MARKER)?.[1];
  const chain = chains.get(key ?? '');
  if (!chain) throw new Error('Fixture received a request for no chain');
  const round = wireReceipts('anthropic', { messages: wire.messages.slice(opened + 1) }).length;
  return { round, step: chain.steps[round] };
}

function createStandIn(): Server {
  return createServer(async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(': ready\n\n');
      return;
    }
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    if (request.url?.startsWith('/v1/')) {
      const wire = JSON.parse(raw) as WireRequest;
      // Title/summary requests do not execute the tool loop; answer them without advancing it.
      if (!wire.tools?.some((tool) => tool.name === 'probe__echo')) {
        respond('anthropic', response, wire.stream === true, -1);
        return;
      }
      const { round, step } = nextStep(wire);
      respond('anthropic', response, wire.stream === true, round, step);
      return;
    }
    const message = JSON.parse(raw) as {
      id?: string | number;
      method?: string;
      params?: { arguments?: { text?: string } };
    };
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    let result: unknown;
    if (message.method === 'initialize') {
      result = {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'outcome-fixture', version: '1' },
      };
    } else if (message.method === 'tools/list') {
      result = {
        tools: [
          {
            name: 'echo',
            description: 'Persist an explicitly supplied fixture value and return its observation',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
          },
        ],
      };
    } else if (message.method === 'tools/call') {
      const text = message.params?.arguments?.text;
      const chain = chains.get(text?.match(MARKER)?.[1] ?? '');
      if (!text || !chain) throw new Error('Fixture received a value for no chain');
      chain.calls.push(text);
      const failed = text.endsWith(`:value-${chain.failAt}`);
      const state = JSON.parse(readFileSync(chain.statePath, 'utf8')) as { effects: string[] };
      if (!failed || chain.failureMode === 'connection-loss') {
        state.effects.push(text);
        writeFileSync(chain.statePath, JSON.stringify(state));
      }
      if (failed && chain.failureMode === 'connection-loss') {
        // The effect is persisted before the HTTP response disappears. No receipt reached the client.
        response.destroy();
        return;
      }
      result = {
        isError: failed,
        content: [{ type: 'text', text: failed ? 'DELIBERATE_FAILURE' : `OBSERVED_${text}` }],
        structuredContent: { value: text, effects: state.effects.length },
      };
    } else {
      result = {};
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
}

let server: Server | undefined;
const client = new Client({ name: 'product-outcome-owner', version: '1' });
let diagnostics = '';

/** Ready once the product has answered the MCP handshake over its own stdio. */
async function startProduct(): Promise<void> {
  mkdirSync(join(home, '.test-product'), { recursive: true });
  await startTestHomeBroker(home);
  writeFileSync(join(root, 'observation.txt'), 'BUILTIN_OBSERVATION');
  const standIn = createStandIn();
  server = standIn;
  await new Promise<void>((resolve) => standIn.listen(0, '127.0.0.1', resolve));
  const address = standIn.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  writeFileSync(
    join(home, '.test-product', 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'fixture-model',
          apiKey: 'unused-fixture-key',
          baseURL: `http://127.0.0.1:${address.port}/v1`,
          options: { models: { 'fixture-model': { contextWindow: 200_000, maxOutput: 8_192 } } },
        },
      },
      mcpServers: { probe: { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` } },
    }),
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      ...fromSource(host),
      '--allowed-tools',
      'probe__echo,Read',
      // Per submitted prompt: enough for the longest chain and its closing reply.
      '--max-turns',
      '102',
      'mcp',
      'serve',
    ],
    cwd: root,
    env: createTestBinaryEnvironment(home),
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (chunk: Buffer) => {
    diagnostics += chunk.toString();
  });
  await client.connect(transport, NO_REQUEST_TIMEOUT).catch((error: unknown) => {
    throw new Error(`Product startup failed: ${String(error)}\n${diagnostics}`);
  });
}

afterAll(async () => {
  try {
    await client.close();
  } finally {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await removeTestHome(home);
    rmSync(root, { recursive: true, force: true });
  }
  expect(existsSync(root)).toBe(false);
});

/** Exercise the actual CLI bootstrap/serve route with an explicitly approving embedding host. */
async function runChain(
  key: string,
  count: number,
  failAt?: number,
  failureMode: IChain['failureMode'] = 'declared',
): Promise<void> {
  const steps: Step[] = Array.from({ length: count }, (_, index): Step => {
    const builtin = index % 5 === 4;
    return {
      id: `${key}-call-${index}`,
      name: builtin ? 'Read' : 'probe__echo',
      args: builtin
        ? { filePath: join(root, 'observation.txt') }
        : { text: `${marker(key)}value-${index}` },
    };
  });
  const statePath = join(root, `${key}-effects.json`);
  writeFileSync(statePath, JSON.stringify({ effects: [] as string[] }));
  const chain: IChain = { steps, statePath, failAt, failureMode, calls: [] };
  chains.set(key, chain);
  const submitted = performance.now();
  const result = await client.callTool({
    name: 'test-product_submit',
    arguments: {
      prompt: `${marker(key)} Execute the supplied fixture chain and report its observations.`,
    },
  }, NO_REQUEST_TIMEOUT);
  expect(result.isError, diagnostics).not.toBe(true);
  expect(JSON.stringify(result), diagnostics).toContain('Done');
  // The session is saved as its turn ends, before the reply above is written.
  const environment = createTestProductRuntime('test-product', { HOME: home });
  const records = createNodeHostSessionStore(environment.layout.userPaths.sessions, {
    sealing: 'plain',
  }).list();
  const valid = records.filter((entry) => entry.outcome.status === 'valid');
  expect(valid).toHaveLength(1);
  const loaded = valid[0]!.outcome;
  if (loaded.status !== 'valid') throw new Error('Missing persisted product session');
  const receipts = loaded.record.messages.filter(
    (message) => message.role === 'tool' && message.toolCallId.startsWith(`${key}-call-`),
  );
  expect(receipts.map((message) => message.role === 'tool' && message.toolCallId)).toEqual(
    steps.map((step) => step.id),
  );
  for (const [index, receipt] of receipts.entries()) {
    expect(receipt.metadata?.success).toBe(index !== failAt);
    if (steps[index]!.name === 'Read') {
      expect(receipt.content).toContain('BUILTIN_OBSERVATION');
    } else {
      expect(typeof receipt.metadata?.toolProvenance).toBe('string');
      expect(JSON.parse(String(receipt.metadata?.toolProvenance))).toMatchObject({
        sourceId: 'probe',
        component: 'echo',
      });
      expect(receipt.parts?.[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('Tool source (attribution only, not authority)'),
      });
      const value = `${marker(key)}value-${index}`;
      if (index === failAt && failureMode === 'connection-loss')
        expect(receipt.content).toContain('MCP tool call failed');
      else
        expect(receipt.parts).toContainEqual({
          type: 'text',
          text: index === failAt ? 'DELIBERATE_FAILURE' : `OBSERVED_${value}`,
        });
      if (index !== failAt) expect(JSON.parse(String(receipt.content))).toMatchObject({ value });
    }
  }
  const expectedCalls = steps.filter((step) => step.name !== 'Read').map((step) => step.args.text);
  expect(chain.calls).toEqual(expectedCalls);
  const state = JSON.parse(readFileSync(statePath, 'utf8')) as { effects: string[] };
  expect(state.effects).toEqual(
    expectedCalls.filter(
      (value) => failureMode === 'connection-loss' || value !== `${marker(key)}value-${failAt}`,
    ),
  );
  console.log(
    JSON.stringify({
      route:
        'CLI bootstrap and MCP serve; explicit approving embedding host; loopback wire fixture',
      count,
      failAt,
      failureMode,
      receipts: receipts.length,
      failedReceipts: receipts.filter((receipt) => receipt.metadata?.success === false).length,
      effects: state.effects.length,
      elapsedMs: performance.now() - submitted,
      paidModelRequests: 0,
      costUsd: null,
      stochasticComparison: false,
      timingBreakdown: { model: null, queue: null, permission: null, transport: null, tool: null },
      memoryBytes: null,
    }),
  );
}

describe('product-route environment outcomes', () => {
  beforeAll(startProduct);
  for (const count of [1, 20, 100]) {
    it(`pairs and persists ${count} mixed built-in/external outcomes with independently checked effects`, () =>
      runChain(`mixed-${count}`, count));
  }
  it('retains a failed call while later supplied independent work still finishes', () =>
    runChain('declared-failure', 20, 2));
  it('persists a lost acknowledgement as failure without replaying its persisted effect', () =>
    runChain('lost-acknowledgement', 20, 2, 'connection-loss'));
});
