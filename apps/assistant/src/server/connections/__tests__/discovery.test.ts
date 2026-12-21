import { describe, expect, it, vi } from 'vitest';

import { discoverMcp, McpDiscoveryFailure, validateMcpUrl } from '../discovery';

const ENDPOINT = 'https://service.example.com/mcp';

function protocolFetch(
  status?: number,
  toolRows?: Record<string, unknown>[],
): typeof globalThis.fetch & { calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const message = init?.body ? (JSON.parse(String(init.body)) as { id?: number; method: string }) : undefined;
    const method = message?.method ?? String(init?.method ?? 'GET');
    calls.push(method);
    if (status !== undefined)
      return new Response(null, { status, headers: { location: 'https://other.example.com/mcp' } });
    if (!message?.id) return new Response(null, { status: 202 });
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'Example', version: '1.0.0' },
          }
        : {
            tools: toolRows ?? [
              { name: 'find', description: 'Find a record', inputSchema: { type: 'object' } },
              { name: 'update', description: 'Change a record', inputSchema: { type: 'object' } },
            ],
          };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch & { calls: string[] };
  fetchImpl.calls = calls;
  return fetchImpl;
}

describe('public MCP endpoint admission', () => {
  it('normalizes a plain HTTPS endpoint', () => {
    expect(validateMcpUrl('https://SERVICE.example.com/mcp')).toBe(ENDPOINT);
  });

  it.each([
    'http://service.example.com/mcp',
    'https://127.0.0.1/mcp',
    'https://[::ffff:7f00:1]/mcp',
    'https://0x7f000001/mcp',
    'https://host.local/mcp',
    'https://metadata.google.internal/mcp',
    'https://service.example.com/mcp?access_token=secret',
    'https://user:pass@service.example.com/mcp',
    'https://service.example.com/mcp#bearer',
    'https://service.example.com/token/mcp',
    'https://service.example.com/mcp/3e9a7f934d5f4c8497e4a9cf7ad3a30f',
  ])('refuses an unsafe or credential-bearing address: %s', (url) => {
    expect(() => validateMcpUrl(url)).toThrowError(McpDiscoveryFailure);
  });
});

describe('MCP discovery', () => {
  it('initializes the protocol and lists tools without invoking one', async () => {
    const fetchImpl = protocolFetch();
    await expect(discoverMcp(ENDPOINT, fetchImpl)).resolves.toEqual({
      server: 'Example',
      tools: [
        { name: 'find', description: 'Find a record' },
        { name: 'update', description: 'Change a record' },
      ],
    });
    expect(fetchImpl.calls).toContain('initialize');
    expect(fetchImpl.calls).toContain('tools/list');
    expect(fetchImpl.calls).not.toContain('tools/call');
  });

  it('calls the default Worker fetch with its global receiver', async () => {
    const protocol = protocolFetch();
    const receiverSensitive = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return protocol(input, init);
    } as typeof globalThis.fetch;
    vi.stubGlobal('fetch', receiverSensitive);
    try {
      await expect(discoverMcp(ENDPOINT)).resolves.toMatchObject({
        server: 'Example',
        tools: [{ name: 'find' }, { name: 'update' }],
      });
      expect(protocol.calls).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not follow a redirect to another host', async () => {
    const fetchImpl = vi.fn(protocolFetch(302));
    await expect(discoverMcp(ENDPOINT, fetchImpl)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('tells the caller when this endpoint needs sign-in', async () => {
    await expect(discoverMcp(ENDPOINT, protocolFetch(401))).rejects.toMatchObject({
      reason: 'sign_in',
    });
  });

  it('reads a streamed result and follows bounded tool pages', async () => {
    const cursors: (string | undefined)[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const message = JSON.parse(String(init?.body)) as {
        id?: number;
        method: string;
        params?: { cursor?: string };
      };
      if (message.method === 'notifications/initialized')
        return new Response(null, { status: 202 });
      let result: Record<string, unknown>;
      if (message.method === 'initialize') {
        result = {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'Paged', version: '1' },
        };
      } else {
        cursors.push(message.params?.cursor);
        result = message.params?.cursor
          ? { tools: [{ name: 'second', inputSchema: { type: 'object' } }] }
          : { tools: [{ name: 'first', inputSchema: { type: 'object' } }], nextCursor: 'page-2' };
      }
      const data = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
      const split = data.indexOf(',"id"') + 1;
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('event: message\r\ndata: ' + data.slice(0, split) + '\r'));
          controller.enqueue(encoder.encode('\ndata: ' + data.slice(split) + '\r\n\r\n'));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;
    await expect(discoverMcp(ENDPOINT, fetchImpl)).resolves.toEqual({
      server: 'Paged',
      tools: [
        { name: 'first', description: '' },
        { name: 'second', description: '' },
      ],
    });
    expect(cursors).toEqual([undefined, 'page-2']);
  });

  it('rejects an oversized response before reading its body', async () => {
    const fetchImpl = (async () =>
      new Response(null, {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': '524289' },
      })) as typeof globalThis.fetch;
    await expect(discoverMcp(ENDPOINT, fetchImpl)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it.each([
    [{ name: 'missing' }],
    [{ name: 'array', inputSchema: { type: 'array' } }],
  ])('does not advertise a tool the runtime cannot use: %j', async (tool) => {
    await expect(discoverMcp(ENDPOINT, protocolFetch(undefined, [tool]))).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });
});
