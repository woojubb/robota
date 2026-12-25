import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { holdClock } from './fixtures/held-clock.js';
import { HANG_ONLY_MS, HANG_ONLY_TIMEOUTS } from './fixtures/session-timeouts.js';
import { openMcpSession, type IMCPSession } from '../client/session.js';
import { admitHttpEndpoint, constructStreamableHttpTransport } from '../client/transport.js';
import { createStdioAdapter } from '../node/stdio.js';
import { MCPActivationAdmissionService } from '../mcp-activation.js';
import { MCPDefinitionRegistry } from '../definition/registry.js';
import { catalogIdentityOf, sameCatalogIdentity } from '../catalog/types.js';
import { classifyMcpFailure } from '../supervisor/connection.js';
import { createNodeHttpEgress } from '../node/http-egress.js';

const version = '2026-07-28';
const requests: {
  method: string;
  params: Record<string, unknown>;
  header?: string;
  session?: string;
  traceparent?: string;
}[] = [];
let session: IMCPSession | undefined;
let listener: ReturnType<typeof createServer> | undefined;

async function openModern(
  change: (
    method: string,
    result: Record<string, unknown>,
  ) => Record<string, unknown> | Promise<Record<string, unknown>> = (_method, result) => result,
  elicitation = false,
  fetch?: typeof globalThis.fetch,
) {
  listener = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    requests.push({
      method: message.method,
      params: message.params,
      header: request.headers['mcp-protocol-version'] as string | undefined,
      session: request.headers['mcp-session-id'] as string | undefined,
      traceparent: request.headers['traceparent'] as string | undefined,
    });
    response.setHeader('content-type', 'application/json');
    response.setHeader('mcp-session-id', 'ignored-legacy-session');
    if (message.method === 'notifications/cancelled') {
      response.writeHead(202).end();
      return;
    }
    const meta = message.params?._meta as Record<string, unknown> | undefined;
    if (
      meta?.['io.modelcontextprotocol/protocolVersion'] !== version ||
      message.method === 'initialize'
    ) {
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32600, message: 'Stateless request metadata required' },
        }),
      );
      return;
    }
    const common = {
      resultType: 'complete',
      ttlMs: 0,
      cacheScope: 'private',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'stateless-fixture', version: '1' } },
    };
    let result: Record<string, unknown>;
    if (message.method === 'server/discover')
      result = {
        ...common,
        supportedVersions: [version],
        capabilities: { tools: {} },
        instructions: 'Untrusted fixture guidance',
      };
    else if (message.method === 'tools/list')
      result = {
        ...common,
        tools: [
          {
            name: 'echo',
            inputSchema: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
              additionalProperties: false,
            },
          },
        ],
      };
    else
      result = {
        ...common,
        content: [{ type: 'text', text: 'actual observation' }],
        structuredContent: { value: 'observed' },
      };
    response.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: await change(message.method, result),
      }),
    );
  });
  await new Promise<void>((resolve) => listener!.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener');
  const admitted = await admitHttpEndpoint(
    { url: `http://127.0.0.1:${address.port}` },
    {
      egress: createNodeHttpEgress({
        policy: { allowedHosts: ['127.0.0.1'] },
        ...(fetch ? { fetch } : {}),
      }),
    },
  );
  if (!admitted.ok) throw new Error(admitted.reason);
  const options = {
    serverId: 'modern',
    protocolVersion: version,
    transport: constructStreamableHttpTransport(admitted.admitted),
    timeouts: HANG_ONLY_TIMEOUTS,
    clientInfo: { name: 'fixture-client', version: '7' },
    ...(elicitation ? { elicitation: true } : {}),
  };
  session = await openMcpSession(options);
  return session;
}

afterEach(async () => {
  vi.useRealTimers();
  await session?.close();
  session = undefined;
  await new Promise<void>((resolve) => (listener ? listener.close(() => resolve()) : resolve()));
  listener = undefined;
  requests.length = 0;
});

describe('explicit stateless MCP session', () => {
  it('does not replay an admitted action when the service requests more input', async () => {
    const client = await openModern(
      (method, result) =>
        method === 'tools/call'
          ? {
              ...result,
              resultType: 'input_required',
              inputRequests: {
                ask: { method: 'elicitation/create', params: { message: 'Continue?' } },
              },
              requestState: 'opaque-state',
            }
          : result,
      true,
    );
    let asked = 0;
    await expect(
      client.callTool(
        'echo',
        {},
        {
          admitDispatch: async (dispatch) => ({ response: dispatch() }),
          ask: async () => {
            asked += 1;
            return { type: 'answer' as const, values: ['yes'] };
          },
        },
      ),
    ).rejects.toThrow(/input_required/u);
    expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(1);
    expect(asked).toBe(0);
  });
  it('sends a call its own traceparent through the SDK, and on no other request', async () => {
    const client = await openModern();
    const address = listener!.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-a1a1a1a1a1a1a1a1-01';

    await client.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS });
    await client.callTool(
      'echo',
      { value: 'input' },
      {
        outboundTraceContext: {
          traceparent,
          allowedOrigins: [`http://127.0.0.1:${address.port}`],
        },
      },
    );
    await client.callTool(
      'echo',
      { value: 'unlisted' },
      { outboundTraceContext: { traceparent, allowedOrigins: ['http://127.0.0.1:1'] } },
    );

    expect(requests.map((request) => [request.method, request.traceparent])).toEqual([
      ['server/discover', undefined],
      ['tools/list', undefined],
      ['tools/call', traceparent],
      ['tools/call', undefined],
    ]);
  });

  it('uses self-contained server discovery, lists and calls without a legacy handshake/session', async () => {
    const client = await openModern();
    const discovery = await client.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS });
    expect(client.identity).toMatchObject({
      serverId: 'modern',
      serverName: 'stateless-fixture',
      serverVersion: '1',
      protocolVersion: version,
      catalogGeneration: expect.any(String),
    });
    expect(client.discoveryCacheHint).toMatchObject({
      ttlMs: 0,
      cacheScope: 'private',
      receivedAtMs: expect.any(Number),
    });
    expect(discovery.tools.cacheHints).toEqual([
      { ttlMs: 0, cacheScope: 'private', receivedAtMs: expect.any(Number) },
    ]);
    expect(discovery.tools.items.map((tool) => tool.name)).toEqual(['echo']);
    const result = await client.callTool('echo', { value: 'input' });
    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'actual observation' }],
      structuredContent: { value: 'observed' },
      isError: false,
    });
    expect(requests.map((request) => request.method)).toEqual([
      'server/discover',
      'tools/list',
      'tools/call',
    ]);
    for (const request of requests) {
      expect(request.params._meta).toEqual({
        'io.modelcontextprotocol/protocolVersion': version,
        'io.modelcontextprotocol/clientCapabilities': {},
        'io.modelcontextprotocol/clientInfo': { name: 'fixture-client', version: '7' },
      });
      expect(request.header).toBe(version);
      expect(request.session).toBeUndefined();
    }
  });

  it('rejects a server that does not support the explicitly selected version without falling back', async () => {
    await expect(
      openModern((method, result) =>
        method === 'server/discover' ? { ...result, supportedVersions: ['2025-11-25'] } : result,
      ),
    ).rejects.toMatchObject({ kind: 'unsupported-protocol-version' });
    expect(requests.map((request) => request.method)).toEqual(['server/discover']);
  });

  it('accepts omitted optional serverInfo without claiming an external version or reusing another carrier catalog', async () => {
    const client = await openModern((_method, result) => ({ ...result, _meta: {} }));
    expect(client.identity).toMatchObject({
      serverName: 'modern',
      serverVersion: '',
      serverInfoProvided: false,
    });
    const first = catalogIdentityOf(client.identity);
    const later = catalogIdentityOf({ ...client.identity, catalogGeneration: 'different-carrier' });
    expect(sameCatalogIdentity(first, later)).toBe(false);
  });

  it.each([
    [
      { ttlMs: -1, cacheScope: 'public' },
      { ttlMs: 0, cacheScope: 'public' },
    ],
    [
      { ttlMs: 1.5, cacheScope: 'public' },
      { ttlMs: 0, cacheScope: 'public' },
    ],
    [
      { ttlMs: 60_000, cacheScope: 'everyone' },
      { ttlMs: 60_000, cacheScope: 'private' },
    ],
    [
      { ttlMs: -1, cacheScope: 'everyone' },
      { ttlMs: 0, cacheScope: 'private' },
    ],
  ])(
    'coerces invalid discovery freshness %j field by field to the safest value, not a refusal',
    async (hint, expected) => {
      const client = await openModern((method, result) =>
        method === 'server/discover' ? { ...result, ...hint } : result,
      );
      expect(client.discoveryCacheHint).toMatchObject(expected);
      expect(requests.map((request) => request.method)).toEqual(['server/discover']);
    },
  );

  it('does not turn input_required into a completed tool result or retry the effect', async () => {
    const client = await openModern((method, result) =>
      method === 'tools/call'
        ? {
            ...result,
            resultType: 'input_required',
            inputRequests: {
              ask: { method: 'elicitation/create', params: { message: 'Which one?' } },
            },
            requestState: 'opaque-state',
          }
        : result,
    );
    await expect(client.callTool('echo', { value: 'input' })).rejects.toThrow(
      /unsupported.*input_required/i,
    );
    await expect(client.callTool('echo', { value: 'input' })).rejects.toThrow(/closed/);
    // No automatic round: the SDK's input_required loop is off, so nothing follows the one call.
    expect(requests.map((request) => request.method)).toEqual(['server/discover', 'tools/call']);
  });

  it('closes the carrier without a retry when the server embeds a request the elicitation bridge cannot answer', async () => {
    const client = await openModern(
      (method, result) =>
        method === 'tools/call'
          ? {
              ...result,
              resultType: 'input_required',
              inputRequests: {
                model: {
                  method: 'sampling/createMessage',
                  params: {
                    messages: [{ role: 'user', content: { type: 'text', text: 'hi' } }],
                    maxTokens: 1,
                  },
                },
              },
              requestState: 'opaque-state',
            }
          : result,
      true,
    );
    const asked: unknown[] = [];
    const ask = async () => {
      asked.push(true);
      return { type: 'cancelled' as const };
    };
    await expect(client.callTool('echo', { value: 'input' }, { ask })).rejects.toThrow(
      /input_required/,
    );
    await expect(client.callTool('echo', { value: 'input' }, { ask })).rejects.toThrow(/closed/);
    expect(asked).toEqual([]);
    // The elicitation capability was declared, and still nothing was sent twice.
    const meta = requests.at(-1)?.params._meta as Record<string, unknown>;
    expect(meta['io.modelcontextprotocol/clientCapabilities']).toEqual({
      elicitation: { form: {} },
    });
    expect(requests.map((request) => request.method)).toEqual(['server/discover', 'tools/call']);
  });

  it('closes the carrier once a server keeps asking past the round cap, and never sends more', async () => {
    const client = await openModern(
      (method, result) =>
        method === 'tools/call'
          ? {
              ...result,
              resultType: 'input_required',
              inputRequests: {
                again: {
                  method: 'elicitation/create',
                  params: {
                    message: 'Again?',
                    requestedSchema: { type: 'object', properties: {} },
                  },
                },
              },
              requestState: 'round',
            }
          : result,
      true,
    );
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return { type: 'answer' as const, values: ['respond'] };
    };
    await expect(client.callTool('echo', { value: 'input' }, { ask })).rejects.toThrow(
      /input_required/,
    );
    await expect(client.callTool('echo', { value: 'input' }, { ask })).rejects.toThrow(/closed/);
    const legs = requests.filter((request) => request.method === 'tools/call');
    // The SDK's cap: one originating leg plus ten rounds, each answered by a person once.
    expect(legs).toHaveLength(11);
    expect(asked).toBe(10);
    expect(legs.slice(1).every((leg) => leg.params['requestState'] === 'round')).toBe(true);
  });

  it('fails the call, asks nothing and sends nothing more when the server embeds a URL-mode elicitation', async () => {
    let calls = 0;
    const client = await openModern(
      (method, result) =>
        method === 'tools/call' && ++calls === 1
          ? {
              ...result,
              resultType: 'input_required',
              inputRequests: {
                link: {
                  method: 'elicitation/create',
                  params: {
                    mode: 'url',
                    message: 'Sign in',
                    url: 'https://example.com/sign-in',
                    elicitationId: 'e1',
                  },
                },
              },
            }
          : result,
      true,
    );
    const asked: unknown[] = [];
    const ask = async () => {
      asked.push(true);
      return { type: 'cancelled' as const };
    };
    // The client refuses the mode it never declared before anything is asked; the server learns it
    // from the failed call. The carrier stays open: a later call still completes.
    await expect(client.callTool('echo', { value: 'input' }, { ask })).rejects.toThrow(/URL-mode/);
    expect(asked).toEqual([]);
    expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(1);
    expect(await client.callTool('echo', { value: 'input' }, { ask })).toMatchObject({
      isError: false,
    });
  });

  it('names an unknown completion discriminator and closes the carrier without replay', async () => {
    const client = await openModern((method, result) =>
      method === 'tools/call' ? { ...result, resultType: 'future_kind' } : result,
    );
    await expect(client.callTool('echo', {})).rejects.toThrow(/unknown-result/);
    await expect(client.callTool('echo', {})).rejects.toThrow(/closed/);
    expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(1);
  });

  it('refuses an input_required result that carries neither input requests nor state', async () => {
    const client = await openModern((method, result) =>
      method === 'tools/call' ? { ...result, resultType: 'input_required' } : result,
    );
    await expect(client.callTool('echo', {})).rejects.toThrow(/invalid-tool-result/);
    await expect(client.callTool('echo', {})).rejects.toThrow(/closed/);
    expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(1);
  });

  it('refuses a result without resultType on the pinned era instead of treating it as complete', async () => {
    const client = await openModern((method, result) => {
      if (method !== 'tools/call') return result;
      const { resultType: _resultType, ...rest } = result;
      return rest;
    });
    const error = await client.callTool('echo', {}).catch((error) => error);
    expect(error.message).toMatch(/invalid-tool-result/);
    expect(classifyMcpFailure(error)).toBe('config');
    await expect(client.callTool('echo', {})).rejects.toThrow(/closed/);
    expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(1);
  });

  it('refuses a list page without resultType rather than returning a partial catalog', async () => {
    const client = await openModern((method, result) => {
      if (method !== 'tools/list') return result;
      const { resultType: _resultType, ...rest } = result;
      return rest;
    });
    await expect(
      client.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS }),
    ).rejects.toMatchObject({ failure: { kind: 'protocol', domain: 'tools' } });
  });

  it('rejects malformed tool results with a permanent, value-free error', async () => {
    const client = await openModern((method, result) =>
      method === 'tools/call' ? { ...result, content: 'malformed-credential-canary' } : result,
    );
    const error = await client.callTool('echo', {}).catch((error) => error);
    expect(error.message).toMatch(/invalid-tool-result/);
    expect(error.message).not.toContain('malformed-credential-canary');
    expect(classifyMcpFailure(error)).toBe('config');
    expect(client.compatibilityDiagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ capability: 'extensions' })]),
    );
    await expect(client.callTool('echo', {})).rejects.toThrow(/closed/);
  });

  it.each([null, 7, 'observed', true, ['observed']])(
    'preserves a completed structured JSON value: %j',
    async (structuredContent) => {
      const client = await openModern((method, result) =>
        method === 'tools/call' ? { ...result, structuredContent } : result,
      );
      expect((await client.callTool('echo', {})).structuredContent).toEqual(structuredContent);
    },
  );

  it('discovers non-object output schemas and boolean property schemas', async () => {
    const client = await openModern((method, result) =>
      method === 'tools/list'
        ? {
            ...result,
            tools: [
              {
                name: 'echo',
                inputSchema: { type: 'object', properties: { value: true } },
                outputSchema: { type: 'string' },
              },
            ],
          }
        : result,
    );
    const catalog = await client.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS });
    expect(catalog.tools.items[0]).toMatchObject({
      inputSchema: { type: 'object', properties: { value: true } },
      outputSchema: { type: 'string' },
    });
  });

  it('refuses a completed result missing required content', async () => {
    const client = await openModern((method, result) => {
      if (method !== 'tools/call') return result;
      const { content: _content, ...rest } = result;
      return rest;
    });
    await expect(client.callTool('echo', {})).rejects.toThrow(/invalid-tool-result/);
    await expect(client.callTool('echo', {})).rejects.toThrow(/closed/);
  });

  it.each([{ cacheScope: 'unknown' }, { ttlMs: -1 }, { ttlMs: 0.5 }])(
    'rejects invalid page metadata %j rather than returning a partial catalog',
    async (hint) => {
      const client = await openModern((method, result) =>
        method === 'tools/list' ? { ...result, ...hint } : result,
      );
      await expect(
        client.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS }),
      ).rejects.toMatchObject({ failure: { kind: 'protocol', domain: 'tools' } });
    },
  );

  it('bounds startup even when an admitted transport never finishes starting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let closed = false;
    let starting!: () => void;
    const start = new Promise<void>((resolve) => {
      starting = resolve;
    });
    const timedOut = expect(
      openMcpSession({
        serverId: 'hung',
        protocolVersion: version,
        timeouts: { ...HANG_ONLY_TIMEOUTS, startupMs: 20 },
        transport: {
          start: () => {
            starting();
            return new Promise<void>(() => undefined);
          },
          send: async () => undefined,
          close: async () => {
            closed = true;
          },
        },
      }),
    ).rejects.toMatchObject({ kind: 'startup-timeout' });
    await start;
    vi.advanceTimersByTime(20);
    await timedOut;
    expect(closed).toBe(true);
  });

  it('does not dispatch a pre-aborted tool call', async () => {
    const client = await openModern();
    const signal = AbortSignal.abort();
    await expect(client.callTool('echo', { value: 'input' }, { signal })).rejects.toThrow();
    expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(0);
  });

  it('closes after a deadline with unknown effects and never replays the call', async () => {
    const fetch = holdClock();
    let release: (() => void) | undefined;
    let arrived!: () => void;
    const arrival = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const client = await openModern(
      (method, result) =>
        method === 'tools/call'
          ? new Promise((resolve) => {
              release = () => resolve(result);
              arrived();
            })
          : result,
      false,
      fetch,
    );
    try {
      const timedOut = expect(
        client.callTool('echo', { value: 'input' }, { timeoutMs: 30 }),
      ).rejects.toThrow('Request timed out');
      await arrival;
      vi.advanceTimersByTime(30);
      await timedOut;
      await expect(client.callTool('echo', { value: 'input' })).rejects.toThrow(/closed/);
      expect(requests.filter((request) => request.method === 'tools/call')).toHaveLength(1);
    } finally {
      release?.();
    }
  });

  it('uses the same exact authority and closes a real stdio child after stateless discovery/calls', async () => {
    const root = await mkdtemp(join(tmpdir(), 'modern-mcp-stdio-'));
    const fixture = fileURLToPath(new URL('./fixtures/stateless-mcp-server.mjs', import.meta.url));
    const definition = {
      name: 'stdio-modern',
      source: 'project' as const,
      origin: 'fixture',
      transport: 'stdio' as const,
      command: process.execPath,
      args: [fixture],
      unsetVariables: [],
    };
    const activation = new MCPDefinitionRegistry(
      [
        {
          name: definition.name,
          source: definition.source,
          origin: definition.origin,
          status: 'resolved',
          definition,
          shadowed: [],
        },
      ],
      { workspace: { repositoryKey: root, trustState: 'trusted', generation: 1 } },
    ).list()[0]!;
    const admission = new MCPActivationAdmissionService();
    admission.approve(activation);
    const adapter = createStdioAdapter({
      admission,
      authority: {
        allowedRoot: root,
        generation: '1',
        startupMs: HANG_ONLY_MS,
        cleanupMs: HANG_ONLY_MS,
        executables: [{ command: process.execPath, args: [[fixture]] }],
        environment: {
          HOME: root,
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '' }
            : {}),
        },
      },
    });
    const admitted = await adapter.admit({ definition, activation });
    if (!admitted.ok) throw new Error(admitted.reason);
    const transport = adapter.construct(admitted.admitted);
    try {
      session = await openMcpSession({
        serverId: definition.name,
        protocolVersion: version,
        transport,
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      const discovery = await session.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS });
      expect(discovery.tools.items.map((tool) => tool.name)).toEqual(['echo']);
      const result = await session.callTool('echo', {});
      expect(result.content[0]?.text).toBe('server/discover,tools/list,tools/call');
      await session.close();
      session = undefined;
      expect('closedDirectChild' in transport && transport.closedDirectChild).toBe(true);
    } finally {
      await transport.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
