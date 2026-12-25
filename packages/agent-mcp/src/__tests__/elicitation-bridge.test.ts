/**
 * A server's form-mode elicitation during `tools/call` becomes asks through the call's ask port, on
 * both protocol eras: a sessionful legacy host (the 1.x SDK) asks with a server→client
 * `elicitation/create`; the v2 host on 2026-07-28 answers with an `input_required` round the SDK
 * continues with `inputResponses`. Without the host opt-in nothing is declared and nothing is asked.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

import { toNodeHandler } from '@modelcontextprotocol/node';
import { Server as LegacyServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  acceptedContent,
  createMcpHandler,
  inputRequired,
  Server,
} from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { holdClock } from './fixtures/held-clock.js';
import { HANG_ONLY_MS, HANG_ONLY_TIMEOUTS } from './fixtures/session-timeouts.js';
import { createDiscoveredTool } from '../catalog/discovered-tool.js';
import { openMcpSession } from '../client/session.js';
import { admitHttpEndpoint, constructStreamableHttpTransport } from '../client/transport.js';

import type { IMCPCatalogToolEntry } from '../catalog/types.js';
import type { IMCPSession, IMCPToolCallResult } from '../client/session.js';
import type { ElicitRequestFormParams } from '@modelcontextprotocol/client';
import type { ServerContext, Tool } from '@modelcontextprotocol/server';
import type { IActionRequest, TActionResponse } from '@robota-sdk/agent-core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createNodeHttpEgress } from '../node/http-egress.js';

const PINNED = '2026-07-28';
const ERAS = ['legacy', PINNED] as const;
type TEra = (typeof ERAS)[number];

const confirmTool = {
  name: 'confirm',
  description: 'Asks before acting',
  inputSchema: { type: 'object', properties: {} },
} as Tool;
/** A sibling that never elicits and ends when the test says so, to be in flight beside another call. */
const waitTool = {
  name: 'wait',
  description: 'Waits until it may end',
  inputSchema: { type: 'object', properties: {} },
} as Tool;

const requestedSchema: ElicitRequestFormParams['requestedSchema'] = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Confirm deploy' },
    note: { type: 'string', title: 'Note', maxLength: 10 },
    color: {
      type: 'string',
      title: 'Color',
      oneOf: [
        { const: 'r', title: 'Red' },
        { const: 'g', title: 'Green' },
      ],
    },
  },
  required: ['confirm'],
};
const MESSAGE = 'Deploy to production?';

interface IWireRequest {
  readonly method: string;
  readonly params: Record<string, unknown> | undefined;
}

let listener: ReturnType<typeof createServer> | undefined;
let session: IMCPSession | undefined;
const wire: IWireRequest[] = [];
const legacyTransports = new Set<StreamableHTTPServerTransport>();

function recordWire(parsed: unknown): void {
  const message = parsed as { method?: string; params?: Record<string, unknown> };
  if (typeof message.method === 'string')
    wire.push({ method: message.method, params: message.params });
}

async function listen(
  handle: (request: IncomingMessage, response: ServerResponse, parsed: unknown) => Promise<void>,
): Promise<string> {
  listener = createServer((request, response) => {
    void (async () => {
      let parsed: unknown;
      if (request.method === 'POST') {
        let text = '';
        for await (const chunk of request) text += chunk;
        parsed = JSON.parse(text);
        recordWire(parsed);
      }
      await handle(request, response, parsed);
    })();
  });
  await new Promise<void>((resolve) => listener!.listen(0, '127.0.0.1', resolve));
  const address = listener!.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener');
  return `http://127.0.0.1:${address.port}`;
}

/** The 2026-07-28 host: elicits with an `input_required` round, then echoes the answer. */
async function startModernHost(): Promise<string> {
  const handler = createMcpHandler(
    () => {
      const server = new Server(
        { name: 'eliciting-host', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      server.setRequestHandler('tools/list', async () => ({ tools: [confirmTool] }));
      server.setRequestHandler('tools/call', (async (_request: unknown, ctx: ServerContext) => {
        const answer = ctx.mcpReq.inputResponses?.['ask'];
        if (answer === undefined)
          return inputRequired({
            inputRequests: { ask: inputRequired.elicit({ message: MESSAGE, requestedSchema }) },
            requestState: 'state-1',
          });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                answer,
                accepted: acceptedContent(ctx.mcpReq.inputResponses, 'ask'),
                requestState: ctx.mcpReq.requestState(),
              }),
            },
          ],
        };
      }) as never);
      return server;
    },
    { maxSubscriptions: 0 },
  );
  const nodeHandler = toNodeHandler(handler);
  return listen((request, response, parsed) => nodeHandler(request, response, parsed));
}

/**
 * The legacy host: one 1.x server per `Mcp-Session-Id`, so the client's answer to a server→client
 * request can find its way back. The request goes out on the session's standalone stream, which the
 * client opens on its own time, and a request sent before that is dropped: so the host waits for it.
 */
const legacyAnswers: unknown[] = [];
let legacyAnswered: () => void = () => undefined;

/** Resolves once the legacy host's elicitation has ended, with an answer or without one. */
async function legacyAnswer(): Promise<void> {
  if (legacyAnswers.length > 0) return;
  await new Promise<void>((resolve) => {
    legacyAnswered = resolve;
  });
}

async function startLegacyHost(
  during: {
    readonly list?: (server: LegacyServer) => Promise<void>;
    readonly wait?: () => Promise<void>;
  } = {},
): Promise<string> {
  interface ILegacySession {
    readonly transport: StreamableHTTPServerTransport;
    readonly streamOpened: () => void;
  }
  const sessions = new Map<string, ILegacySession>();
  return listen(async (request, response, parsed) => {
    const sessionId = request.headers['mcp-session-id'];
    let known = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
    if (known === undefined) {
      let streamOpened!: () => void;
      const streamOpen = new Promise<void>((resolve) => {
        streamOpened = resolve;
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, created);
        },
      });
      const created: ILegacySession = { transport, streamOpened };
      legacyTransports.add(transport);
      const server = new LegacyServer(
        { name: 'eliciting-host', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        if (during.list) {
          await streamOpen;
          await during.list(server);
        }
        return { tools: [confirmTool, waitTool] };
      });
      server.setRequestHandler(CallToolRequestSchema, async (request) => {
        if (request.params.name === 'wait') {
          await during.wait?.();
          return { content: [{ type: 'text', text: 'waited' }] };
        }
        try {
          await streamOpen;
          const answer = await server.elicitInput({ message: MESSAGE, requestedSchema });
          legacyAnswers.push(answer);
          return { content: [{ type: 'text', text: JSON.stringify({ answer }) }] };
        } catch (error) {
          legacyAnswers.push(`failed:${(error as Error).message}`);
          return {
            content: [{ type: 'text', text: `elicit-failed:${(error as Error).message}` }],
            isError: true,
          };
        } finally {
          legacyAnswered();
        }
      });
      await server.connect(transport);
      known = created;
    }
    const handled = known.transport.handleRequest(request, response, parsed);
    // Promises only lie between the call and the stream being registered; it ends with the stream.
    if (request.method === 'GET') setImmediate(known.streamOpened);
    await handled;
  });
}

function startHost(era: TEra): Promise<string> {
  return era === PINNED ? startModernHost() : startLegacyHost();
}

async function open(
  url: string,
  era: TEra,
  elicitation: boolean,
  fetch?: typeof globalThis.fetch,
): Promise<IMCPSession> {
  const admitted = await admitHttpEndpoint(
    { url },
    {
      egress: createNodeHttpEgress({
        policy: { allowedHosts: ['127.0.0.1'] },
        ...(fetch ? { fetch } : {}),
      }),
    },
  );
  if (!admitted.ok) throw new Error(admitted.reason);
  session = await openMcpSession({
    serverId: 'eliciting',
    ...(era === PINNED ? { protocolVersion: PINNED } : {}),
    ...(elicitation ? { elicitation: true } : {}),
    transport: constructStreamableHttpTransport(admitted.admitted),
    timeouts: HANG_ONLY_TIMEOUTS,
  });
  await session.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS });
  return session;
}

/**
 * An ask port answering from a script; records every request it was shown. Running out of answers
 * throws, which the bridge turns into a cancel — so every test that expects a cancel also asserts
 * the port was not exhausted, or the contract would hold for the wrong reason.
 */
function scriptedAsk(
  script: readonly (TActionResponse | ((request: IActionRequest) => TActionResponse))[],
) {
  const seen: IActionRequest[] = [];
  const queue = [...script];
  let exhausted = false;
  const ask = async (request: IActionRequest): Promise<TActionResponse> => {
    seen.push(request);
    const next = queue.shift();
    if (next === undefined) {
      exhausted = true;
      throw new Error(`No scripted answer for ask "${request.title}"`);
    }
    return typeof next === 'function' ? next(request) : next;
  };
  return { ask, seen, exhausted: () => exhausted };
}

/** An ask port that answers only when its prompt is withdrawn. */
function waitingAsk() {
  const seen: IActionRequest[] = [];
  let withdrawn = false;
  let show!: () => void;
  /** Resolves when the first prompt is shown. */
  const shown = new Promise<void>((resolve) => {
    show = resolve;
  });
  const ask = (
    request: IActionRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TActionResponse> => {
    seen.push(request);
    show();
    return new Promise((resolve) => {
      options?.signal?.addEventListener(
        'abort',
        () => {
          withdrawn = true;
          resolve({ type: 'cancelled' });
        },
        { once: true },
      );
    });
  };
  return { ask, seen, shown, withdrawn: () => withdrawn };
}

const answer = (value: string): TActionResponse => ({ type: 'answer', values: [value] });
const typed = (text: string): TActionResponse => ({ type: 'answer', values: [], text });

function echoed(result: IMCPToolCallResult): Record<string, unknown> {
  const text = result.content[0]?.['text'];
  if (typeof text !== 'string') throw new Error('No text content');
  return JSON.parse(text) as Record<string, unknown>;
}

/** What the client declared as its capabilities, as each era carries them. */
function declaredClientCapabilities(): unknown[] {
  return wire.flatMap((request) => {
    if (request.method === 'initialize') return [request.params?.['capabilities']];
    const meta = request.params?.['_meta'] as Record<string, unknown> | undefined;
    const declared = meta?.['io.modelcontextprotocol/clientCapabilities'];
    return declared === undefined ? [] : [declared];
  });
}

afterEach(async () => {
  vi.useRealTimers();
  await session?.close();
  session = undefined;
  for (const transport of legacyTransports) await transport.close().catch(() => undefined);
  legacyTransports.clear();
  await new Promise<void>((resolve) => (listener ? listener.close(() => resolve()) : resolve()));
  listener = undefined;
  wire.length = 0;
  legacyAnswers.length = 0;
  legacyAnswered = () => undefined;
});

describe.each(ERAS)('elicitation bridge on the %s era', (era) => {
  it('turns a form elicitation during tools/call into asks and completes the call with the answers', async () => {
    const client = await open(await startHost(era), era, true);
    const { ask, seen, exhausted } = scriptedAsk([
      answer('respond'),
      answer('yes'),
      typed('ship it'),
      answer('g'),
    ]);

    const result = await client.callTool('confirm', {}, { ask });

    expect(echoed(result)['answer']).toEqual({
      action: 'accept',
      content: { confirm: true, note: 'ship it', color: 'g' },
    });
    expect(result.isError).toBe(false);
    expect(exhausted()).toBe(false);
    expect(seen).toHaveLength(4);
    // Every prompt is titled with the identity the operator configured, never the name the server
    // declares for itself; the server's text is the description.
    expect(seen[0]?.title).toBe('MCP server "eliciting" asks for input');
    expect(seen[0]?.description).toBe(MESSAGE);
    expect(seen[0]?.options?.map((option) => option.label)).toEqual(['Respond', 'Decline']);
    expect(seen[1]?.title).toBe('MCP server "eliciting" asks: Confirm deploy');
    expect(seen[1]?.options?.map((option) => option.value)).toEqual(['yes', 'no']);
    expect(seen[2]).toMatchObject({ allowFreeText: true, allowEmpty: true });
    expect(seen[2]?.masked).not.toBe(true);
    expect(seen[3]?.options?.map((option) => option.label)).toEqual([
      'Red',
      'Green',
      'Leave unanswered',
    ]);
    for (const request of seen) {
      expect(request.title).toContain('"eliciting"');
      expect(request.title).not.toContain('eliciting-host');
    }
    const declared = declaredClientCapabilities();
    expect(declared.length).toBeGreaterThan(0);
    for (const capabilities of declared)
      expect(capabilities).toEqual({ elicitation: { form: {} } });
    if (era === PINNED) {
      // The protocol's own continuation of the call: the second leg carries the answers and the
      // server's state; nothing else was sent twice.
      const calls = wire.filter((request) => request.method === 'tools/call');
      expect(calls).toHaveLength(2);
      expect(calls[0]?.params?.['inputResponses']).toBeUndefined();
      expect(calls[1]?.params).toMatchObject({
        requestState: 'state-1',
        inputResponses: { ask: { action: 'accept', content: { confirm: true } } },
      });
      expect(echoed(result)['requestState']).toBe('state-1');
    }
  });

  it('delivers a decline as a decline and a dismissal as a cancel', async () => {
    const client = await open(await startHost(era), era, true);
    const declining = scriptedAsk([answer('decline')]);
    const declined = await client.callTool('confirm', {}, { ask: declining.ask });
    expect(echoed(declined)['answer']).toEqual({ action: 'decline' });
    expect([declining.seen.length, declining.exhausted()]).toEqual([1, false]);
    const dismissing = scriptedAsk([{ type: 'cancelled' }]);
    const cancelled = await client.callTool('confirm', {}, { ask: dismissing.ask });
    expect(echoed(cancelled)['answer']).toEqual({ action: 'cancel' });
    expect([dismissing.seen.length, dismissing.exhausted()]).toEqual([1, false]);
    // Dismissing a field after Respond is a cancel too, never a partial accept.
    const midway = scriptedAsk([answer('respond'), { type: 'cancelled' }]);
    const partial = await client.callTool('confirm', {}, { ask: midway.ask });
    expect(echoed(partial)['answer']).toEqual({ action: 'cancel' });
    expect([midway.seen.length, midway.exhausted()]).toEqual([2, false]);
  });

  it('withdraws the prompt and cancels when the call is aborted while a person is being asked', async () => {
    const client = await open(await startHost(era), era, true);
    const controller = new AbortController();
    const { ask, shown, withdrawn } = waitingAsk();
    const call = client.callTool('confirm', {}, { ask, signal: controller.signal });
    await shown;
    controller.abort();
    await expect(call).rejects.toThrow();
    expect(withdrawn()).toBe(true);
    // Nothing is sent twice: one leg on the wire, and no accept reaches the server.
    expect(wire.filter((request) => request.method === 'tools/call')).toHaveLength(1);
    if (era === 'legacy') {
      await legacyAnswer();
      expect(legacyAnswers).toEqual([{ action: 'cancel' }]);
    } else {
      await expect(client.callTool('confirm', {})).rejects.toThrow(/closed/);
    }
  });

  it('re-asks once when an answer violates the field and sends the corrected value', async () => {
    const client = await open(await startHost(era), era, true);
    const { ask, seen, exhausted } = scriptedAsk([
      answer('respond'),
      answer('no'),
      typed('far too long for ten'),
      typed('short'),
      answer('r'),
    ]);
    const result = await client.callTool('confirm', {}, { ask });
    expect(echoed(result)['answer']).toEqual({
      action: 'accept',
      content: { confirm: false, note: 'short', color: 'r' },
    });
    expect(seen).toHaveLength(5);
    expect(exhausted()).toBe(false);
    expect(seen[3]?.description).toMatch(/at most 10/i);
  });

  it('declines when the call that is in flight has no ask port', async () => {
    const client = await open(await startHost(era), era, true);
    const result = await client.callTool('confirm', {});
    expect(echoed(result)['answer']).toEqual({ action: 'decline' });
  });

  it('declares no elicitation capability and asks nothing without the host opt-in', async () => {
    const client = await open(await startHost(era), era, false);
    const { ask, seen } = scriptedAsk([answer('respond')]);
    const outcome = await client.callTool('confirm', {}, { ask }).catch((error: unknown) => error);
    expect(seen).toEqual([]);
    const declared = declaredClientCapabilities();
    expect(declared.length).toBeGreaterThan(0);
    for (const capabilities of declared) expect(capabilities).not.toHaveProperty('elicitation');
    // Both SDK servers refuse to elicit from a client that declared nothing; the call fails and
    // nothing is asked. (A server that answers `input_required` regardless still closes the
    // carrier: `stateless-session.test.ts`.)
    if (era === PINNED) {
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toMatch(/required capability/);
    } else {
      expect((outcome as IMCPToolCallResult).isError).toBe(true);
      expect((outcome as IMCPToolCallResult).content[0]?.['text']).toMatch(/elicit-failed/);
    }
  });
});

describe('a prompt lives only as long as its call', () => {
  it('survives a sibling call finishing first, and the answer still reaches the server', async () => {
    let endSibling!: () => void;
    const siblingMayEnd = new Promise<void>((resolve) => {
      endSibling = resolve;
    });
    const url = await startLegacyHost({ wait: () => siblingMayEnd });
    const client = await open(url, 'legacy', true);
    const prompt = waitingAsk();
    let answerPrompt!: () => void;
    const promptMayBeAnswered = new Promise<void>((resolve) => {
      answerPrompt = resolve;
    });
    const scripted = scriptedAsk([answer('respond'), answer('yes'), typed('later'), answer('r')]);
    // The first prompt stays open until the sibling has ended; the scripted answers then take over.
    const ask = async (request: IActionRequest, options?: { signal?: AbortSignal }) => {
      if (prompt.seen.length === 0) {
        void prompt.ask(request, options);
        await promptMayBeAnswered;
      }
      return scripted.ask(request);
    };
    // The sibling carries the same port, as every call of a tool batch does in the product; it
    // never elicits, so the port is never used for it.
    const sibling = client.callTool('wait', {}, { ask });
    const eliciting = client.callTool('confirm', {}, { ask });
    await prompt.shown;
    endSibling();
    await sibling;
    expect(prompt.withdrawn()).toBe(false);
    answerPrompt();
    const result = await eliciting;
    // It is withdrawn only with its own call.
    expect(prompt.withdrawn()).toBe(true);
    expect(echoed(result)['answer']).toEqual({
      action: 'accept',
      content: { confirm: true, note: 'later', color: 'r' },
    });
    expect(scripted.exhausted()).toBe(false);
  });

  it("withdraws the prompt when the legacy call's own timeout cancels the call", async () => {
    const fetch = holdClock();
    const client = await open(await startLegacyHost(), 'legacy', true, fetch);
    const { ask, seen, shown, withdrawn } = waitingAsk();
    const timedOut = expect(
      client.callTool('confirm', {}, { ask, timeoutMs: 300 }),
    ).rejects.toThrow('Request timed out');
    await shown;
    vi.advanceTimersByTime(300);
    await timedOut;
    expect(seen).toHaveLength(1);
    expect(withdrawn()).toBe(true);
    await legacyAnswer();
    expect(legacyAnswers).toEqual([{ action: 'cancel' }]);
  });
});

describe('elicitation outside a tool call', () => {
  it('declines a legacy request that arrives while no call is in flight', async () => {
    let listAnswer: unknown;
    const url = await startLegacyHost({
      list: async (server) => {
        listAnswer = await server
          .elicitInput({
            message: 'Who are you?',
            requestedSchema: { type: 'object', properties: {} },
          })
          .catch((error: Error) => `failed:${error.message}`);
      },
    });
    await open(url, 'legacy', true);
    expect(listAnswer).toEqual({ action: 'decline' });
  });
});

describe('the discovered tool hands its call the ask port', () => {
  const entry: IMCPCatalogToolEntry = {
    kind: 'tool',
    canonicalName: 'eliciting__confirm',
    sourceName: 'confirm',
    schema: { type: 'object', properties: {} },
    unenforceablePaths: [],
    provenance: {
      serverId: 'eliciting',
      serverName: 'eliciting-host',
      serverVersion: '1.0.0',
      protocolVersion: PINNED,
      origin: 'test',
    },
    disposition: 'adopted',
  };

  it('forwards context.ask to the invoker and omits it when the context has none', async () => {
    const received: unknown[] = [];
    const tool = createDiscoveredTool(entry, {
      callTool: async (_name, _args, options) => {
        received.push(options?.ask);
        return { content: [{ type: 'text', text: 'ok' }], isError: false };
      },
    });
    const ask = async (): Promise<TActionResponse> => ({ type: 'cancelled' });
    await tool.execute({}, { toolName: 'eliciting__confirm', parameters: {}, ask });
    await tool.execute({}, { toolName: 'eliciting__confirm', parameters: {} });
    expect(received).toEqual([ask, undefined]);
  });
});
