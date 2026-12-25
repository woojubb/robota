import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStreamableHttpAdapter } from '../client/transport.js';
import { openMcpSession } from '../client/session.js';
import { MCPTransportEgressRefusedError } from '../client/http-egress.js';
import { classifyMcpFailure } from '../supervisor/connection.js';
import { HANG_ONLY_MS, HANG_ONLY_TIMEOUTS } from './fixtures/session-timeouts.js';
import { startMockMcpServer } from './mock-mcp-server.js';
import { createNodeHttpEgress } from '../node/http-egress.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('actual MCP pinned HTTP requests and stream lifetime', () => {
  it('pins an authentication retry and sends only the fresh fixture credential to the admitted Host', async () => {
    const server = await startMockMcpServer({ capabilities: {}, unauthorizedFirstRequests: 1 });
    cleanups.push(() => server.close());
    const url = new URL(server.url);
    url.hostname = 'pinned-mcp-fixture.invalid';
    let authorizations = 0;
    const rejected = vi.fn(async () => 'retry' as const);
    const lookup = vi.fn(async () => ['127.0.0.1']);
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({ policy: { allowedHosts: [url.hostname] }, lookup }),
    });
    const admission = await adapter.admit({
      url: url.href,
      authentication: {
        serverId: 'fixture',
        securityIdentity: 'fixture-only',
        authenticator: {
          authorize: async () => ({ Authorization: `fixture-${++authorizations}` }),
          onRejected: rejected,
        },
      },
    });
    if (!admission.ok) throw new Error('Fixture endpoint was not admitted');
    const session = await openMcpSession({
      serverId: 'fixture',
      transport: adapter.construct(admission.admitted),
      timeouts: HANG_ONLY_TIMEOUTS,
    });
    cleanups.unshift(() => session.close());
    expect(
      server.requests
        .filter((request) => request.method === 'POST')
        .map((request) => request.headers.authorization),
    ).toEqual(['fixture-1', 'fixture-2', 'fixture-3']);
    expect(server.requests.every((request) => request.headers.host === url.host)).toBe(true);
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('does not dispatch a late owner authorization or request another credential after transport close', async () => {
    let resolveAuthorization!: (headers: Readonly<Record<string, string>>) => void;
    let started!: () => void;
    const authorizing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const authorize = vi.fn(() => {
      started();
      return new Promise<Readonly<Record<string, string>>>((resolve) => {
        resolveAuthorization = resolve;
      });
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 202 }));
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({ lookup: async () => ['8.8.8.8'], fetch }),
    });
    const admission = await adapter.admit({
      url: 'https://mcp-fixture.invalid/mcp',
      authentication: {
        serverId: 'fixture',
        securityIdentity: 'fixture-only',
        authenticator: { authorize, onRejected: async () => 'fail' },
      },
    });
    if (!admission.ok) throw new Error('Fixture endpoint was not admitted');
    const transport = adapter.construct(admission.admitted);
    cleanups.unshift(async () => {
      resolveAuthorization?.({ Authorization: 'fixture-only' });
      await transport.close();
    });
    const pending = transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const rejected = expect(pending).rejects.toThrow();
    await authorizing;
    await transport.close();
    resolveAuthorization({ Authorization: 'fixture-only' });
    await rejected;
    await expect(transport.send({ jsonrpc: '2.0', id: 2, method: 'ping' })).rejects.toThrow();
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('initializes through the injected address with the original Host and no OS DNS fallback', async () => {
    const server = await startMockMcpServer({ capabilities: {} });
    cleanups.push(() => server.close());
    const url = new URL(server.url);
    url.hostname = 'pinned-mcp-fixture.invalid';
    const lookup = vi.fn(async () => ['127.0.0.1']);
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({
        policy: { allowedHosts: [url.hostname] },
        lookup,
      }),
    });
    const admission = await adapter.admit({ url: url.href });
    if (!admission.ok) throw new Error('Fixture endpoint was not admitted');
    const session = await openMcpSession({
      serverId: 'fixture',
      transport: adapter.construct(admission.admitted),
      timeouts: HANG_ONLY_TIMEOUTS,
    });
    cleanups.unshift(() => session.close());
    expect(server.requests.filter((request) => request.method === 'POST')).toHaveLength(2);
    expect(server.requests.every((request) => request.headers.host === url.host)).toBe(true);
    expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('closes its actual persistent SSE stream and completed request connections on session close', async () => {
    const connectionsClosed: Promise<void>[] = [];
    let opened!: () => void;
    const streamOpened = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const server = createServer((request, response) => {
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(': fixture\n\n');
        opened();
        return;
      }
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const message = JSON.parse(Buffer.concat(chunks).toString()) as {
          id?: number;
          method?: string;
        };
        if (message.method === 'initialize') {
          response.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 'fixture-session',
          });
          response.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: {},
                serverInfo: { name: 'fixture', version: '1' },
              },
            }),
          );
        } else response.writeHead(202).end();
      });
    });
    server.on('connection', (socket) => {
      connectionsClosed.push(new Promise((resolve) => socket.once('close', () => resolve())));
    });
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture listener unavailable');
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({ policy: { allowedHosts: ['127.0.0.1'] } }),
    });
    const admission = await adapter.admit({ url: `http://127.0.0.1:${address.port}/mcp` });
    if (!admission.ok) throw new Error('Fixture endpoint was not admitted');
    const session = await openMcpSession({
      serverId: 'fixture',
      transport: adapter.construct(admission.admitted),
      timeouts: HANG_ONLY_TIMEOUTS,
    });
    cleanups.unshift(() => session.close());
    await streamOpened;
    await session.close();
    await Promise.all(connectionsClosed);
  });

  it('rechecks DNS after admission before a trusted test carrier can contact a healthy private server', async () => {
    const server = await startMockMcpServer({ capabilities: {} });
    cleanups.push(() => server.close());
    const lookup = vi.fn().mockResolvedValueOnce(['8.8.8.8']).mockResolvedValue(['127.0.0.1']);
    const carrier = vi.fn<typeof globalThis.fetch>((_input, init) =>
      globalThis.fetch(server.url, init),
    );
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({ lookup, fetch: carrier }),
    });
    const admission = await adapter.admit({ url: 'http://pinned-mcp-fixture.invalid/mcp' });
    if (!admission.ok) throw new Error('Public initial answer was not admitted');
    let failure: unknown;
    try {
      const session = await openMcpSession({
        serverId: 'fixture',
        transport: adapter.construct(admission.admitted),
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      cleanups.unshift(() => session.close());
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(MCPTransportEgressRefusedError);
    expect(failure).toMatchObject({ reason: 'private_destination' });
    expect(classifyMcpFailure(failure)).toBe('config');
    expect(carrier).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(0);
  });

  it('resolves every actual SSE reconnect and preserves its resumption token', async () => {
    const hosts: (string | undefined)[] = [];
    const resumed: (string | undefined)[] = [];
    let reconnected!: () => void;
    const reconnect = new Promise<void>((resolve) => {
      reconnected = resolve;
    });
    const server = createServer((request, response) => {
      hosts.push(request.headers.host);
      if (request.method === 'GET') {
        resumed.push(request.headers['last-event-id'] as string | undefined);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (resumed.length === 1)
          response.end(
            'retry: 10\nid: fixture-resumption\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
          );
        else {
          response.write(': fixture\n\n');
          reconnected();
        }
        return;
      }
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const message = JSON.parse(Buffer.concat(chunks).toString()) as {
          id?: number;
          method?: string;
        };
        if (message.method === 'initialize') {
          response.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 'fixture-session',
          });
          response.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: {},
                serverInfo: { name: 'fixture', version: '1' },
              },
            }),
          );
        } else response.writeHead(202).end();
      });
    });
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture listener unavailable');
    const endpoint = new URL(`http://reconnect-mcp-fixture.invalid:${address.port}/mcp`);
    const lookup = vi.fn(async () => ['127.0.0.1']);
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({ policy: { allowedHosts: [endpoint.hostname] }, lookup }),
    });
    const admission = await adapter.admit({ url: endpoint.href });
    if (!admission.ok) throw new Error('Fixture endpoint was not admitted');
    const session = await openMcpSession({
      serverId: 'fixture',
      transport: adapter.construct(admission.admitted),
      timeouts: HANG_ONLY_TIMEOUTS,
    });
    cleanups.unshift(() => session.close());
    await reconnect;
    expect(resumed).toEqual([undefined, 'fixture-resumption']);
    expect(hosts.every((host) => host === endpoint.host)).toBe(true);
    // This fixture's explicit hostname allowlist skips admission DNS; every actual request resolves.
    expect(hosts).toHaveLength(4);
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  it.each(['its stream is open', 'a reconnect is due'] as const)(
    'dispatches nothing after a close while %s',
    async (moment) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      // Between a timer or a stream's end and the carrier there are promises only.
      const promisesSettled = () => new Promise<void>((resolve) => setImmediate(resolve));
      let start!: (stream: ReadableStreamDefaultController<Uint8Array>) => void;
      const streamOpened = new Promise<ReadableStreamDefaultController<Uint8Array>>((resolve) => {
        start = resolve;
      });
      const carrier = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
        if (init?.method === 'GET')
          return new Response(new ReadableStream<Uint8Array>({ start }), {
            headers: { 'content-type': 'text/event-stream' },
          });
        const message = JSON.parse(String(init?.body)) as { id?: number; method: string };
        if (message.method !== 'initialize') return new Response(null, { status: 202 });
        return Response.json({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            serverInfo: { name: 'fixture', version: '1' },
          },
        });
      });
      const adapter = createStreamableHttpAdapter({
        egress: createNodeHttpEgress({ lookup: async () => ['8.8.8.8'], fetch: carrier }),
      });
      const admission = await adapter.admit({ url: 'https://mcp-fixture.invalid/mcp' });
      if (!admission.ok) throw new Error('Fixture endpoint was not admitted');
      const session = await openMcpSession({
        serverId: 'fixture',
        transport: adapter.construct(admission.admitted),
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      cleanups.unshift(() => session.close());
      const stream = await streamOpened;
      stream.enqueue(new TextEncoder().encode('retry: 10\nid: fixture-resumption\ndata: \n\n'));
      if (moment === 'a reconnect is due') stream.close();
      await promisesSettled();
      expect(vi.getTimerCount()).toBe(moment === 'a reconnect is due' ? 1 : 0);
      const dispatched = carrier.mock.calls.length;

      await session.close();
      await promisesSettled();
      vi.advanceTimersByTime(HANG_ONLY_MS);
      await promisesSettled();

      expect(carrier).toHaveBeenCalledTimes(dispatched);
    },
  );
});
