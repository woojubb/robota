import {
  PERMISSIVE_TOOL_SCHEMA_PROFILE,
  STRICT_TOOL_SCHEMA_PROFILE,
  projectToolSchema,
  type IToolSchema,
} from '@robota-sdk/agent-core';
import { createWebFetchEgress } from '@robota-sdk/agent-mcp';
import { DomainError, type IExecutionContext, type IUsage } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { runAgentSegment, type IModelReply, type TLoopMessage } from '../agent-loop.js';
import { createAgentRunCapability, type IAgentRunRunRequest } from '../agent-run.js';
import { connectMcpServers, type IHostedTools } from '../mcp-tools.js';

const CTX = { projectId: 'p_test', connections: [] };
const usage: IUsage = {
  units: 15,
  detail: { promptTokens: 10, completionTokens: 5 },
  status: 'reported',
};
const signal = new AbortController().signal;
const RUN = { projectId: 'p_test', runId: 'run-mcp-1' };

/** A minimal MCP server behind fetch: initialize, tools/list and tools/call, with a bearer check. */
function mcpServer(options: { token?: string; status?: number; tools?: unknown[] } = {}) {
  const seen: {
    method: string;
    auth: string | null;
    run: string | null;
    project: string | null;
  }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (options.status) return new Response('no', { status: options.status });
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const message = (await request.json()) as { id?: number; method: string; params?: any };
    seen.push({
      method: message.method,
      auth: request.headers.get('authorization'),
      run: request.headers.get('robota-run-id'),
      project: request.headers.get('robota-project-id'),
    });
    if (options.token && request.headers.get('authorization') !== `Bearer ${options.token}`)
      return new Response('unauthorized', { status: 401 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) =>
      Response.json(
        { jsonrpc: '2.0', id: message.id, result },
        { headers: { 'content-type': 'application/json' } },
      );
    switch (message.method) {
      case 'initialize':
        return reply({
          protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'test', version: '1' },
        });
      case 'tools/list':
        return reply({
          tools: options.tools ?? [
            {
              name: 'lookup',
              description: 'Look a thing up',
              inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
              annotations: { readOnlyHint: true },
            },
            {
              name: 'delete_all',
              description: 'Dangerous',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        });
      case 'tools/call':
        return reply({
          content: [{ type: 'text', text: `found ${message.params.arguments.q}` }],
          isError: false,
        });
      default:
        return Response.json({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'nope' },
        });
    }
  };
  return { fetch, seen };
}

describe('agent.run@1 MCP servers in the request', () => {
  const capability = createAgentRunCapability({ models: ['a'], defaultModel: 'a' });
  const server = { name: 'shop', url: 'https://mcp.example/mcp' };

  it('takes https servers with headers, an allow list and an approval mode', () => {
    expect(
      capability.normalize(
        {
          input: 'x',
          mcpServers: [
            {
              ...server,
              headers: { authorization: 'Bearer t' },
              allowedTools: ['lookup'],
              requireApproval: 'always',
            },
          ],
        },
        CTX,
      ),
    ).toMatchObject({ mcpServers: [{ name: 'shop', requireApproval: 'always' }] });
  });

  it('refuses insecure, duplicate, oversized or misnamed servers, and function tools named like MCP tools', () => {
    const headers = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`h${i}`, 'v']));
    for (const raw of [
      { input: 'x', mcpServers: [{ ...server, url: 'http://mcp.example/mcp' }] },
      { input: 'x', mcpServers: [server, server] },
      { input: 'x', mcpServers: [{ ...server, name: 'Shop' }] },
      { input: 'x', mcpServers: [{ ...server, headers }] },
      { input: 'x', mcpServers: [{ ...server, headers: { 'robota-run-id': 'forged' } }] },
      { input: 'x', mcpServers: [{ ...server, requireApproval: 'sometimes' }] },
      {
        input: 'x',
        mcpServers: [{ ...server, requireApprovalFor: ['a'], skipApprovalFor: ['a'] }],
      },
      {
        input: 'x',
        mcpServers: Array.from({ length: 6 }, (_, i) => ({ ...server, name: `s${i}` })),
      },
      {
        input: 'x',
        tools: [{ name: 'shop__lookup', description: 'd', parameters: { type: 'object' } }],
      },
    ]) {
      expect(() => capability.normalize(raw, CTX), JSON.stringify(raw).slice(0, 80)).toThrow(
        DomainError,
      );
    }
  });

  it('wants a decision for an MCP call and an output for a function call', () => {
    const asked = {
      toolCalls: [
        { id: 'm1', name: 'shop__lookup', arguments: {}, server: 'shop' },
        { id: 'f1', name: 'mine', arguments: {} },
      ],
    };
    const answer = capability.normalizeAnswer!;
    expect(
      answer(
        {
          toolResults: [
            { toolCallId: 'm1', approve: true },
            { toolCallId: 'f1', output: 'ok' },
          ],
        },
        asked,
      ),
    ).toBeDefined();
    expect(() =>
      answer(
        {
          toolResults: [
            { toolCallId: 'm1', output: 'x' },
            { toolCallId: 'f1', output: 'ok' },
          ],
        },
        asked,
      ),
    ).toThrow(/MCP call/);
    expect(() =>
      answer(
        {
          toolResults: [
            { toolCallId: 'm1', approve: true },
            { toolCallId: 'f1', approve: true },
          ],
        },
        asked,
      ),
    ).toThrow(/function call/);
    const declined = (extra: Record<string, unknown>) =>
      answer(
        {
          toolResults: [
            { toolCallId: 'm1', ...extra },
            { toolCallId: 'f1', output: 'ok' },
          ],
        },
        asked,
      );
    expect(declined({ approve: false, reason: 'Not on Fridays.' })).toBeDefined();
    expect(() => declined({ approve: true, reason: 'Fine.' })).toThrow(DomainError);
    expect(() => declined({ approve: false, reason: 'x'.repeat(501) })).toThrow(DomainError);
  });
});

describe('connecting to MCP servers', () => {
  it.each([
    ['list.events', 'list_events'],
    ['list\u{1f4c5}events', 'list__events'],
    ['x'.repeat(58) + 'a', 'x'.repeat(58) + 'b'],
  ])('refuses ambiguous offered names including %s in either discovery order', async (a, b) => {
    for (const names of [[a, b], [b, a]]) {
      const server = mcpServer({
        tools: names.map((name) => ({ name, inputSchema: { type: 'object' } })),
      });
      await expect(connectMcpServers(
        [{ name: 'shop', url: 'https://mcp.example/mcp' }],
        createWebFetchEgress(server.fetch), signal, RUN,
      )).rejects.toMatchObject({ reason: 'agent.run/mcp-refused' });
      expect(server.seen.map(({ method }) => method)).not.toContain('tools/call');
    }
  });

  it('uses the exact raw grant before projecting an allowed name to its wire spelling', async () => {
    const name = 'list\u{1f4c5}events';
    const server = mcpServer({
      tools: ['list__events', name].map((tool) => ({ name: tool, inputSchema: { type: 'object' } })),
    });
    const hosted = await connectMcpServers(
      [{ name: 'shop', url: 'https://mcp.example/mcp', allowedTools: [name] }],
      createWebFetchEgress(server.fetch), signal, RUN,
    );
    try {
      expect(hosted.tools).toMatchObject([{ name: 'shop__list__events', toolName: name }]);
    } finally {
      await hosted.close();
    }
  });

  it('keeps an app-only tool out of model offers and calls even when explicitly allowed', async () => {
    const inputSchema = { type: 'object' };
    const server = mcpServer({
      tools: [
        { name: 'reset', inputSchema, _meta: { ui: { visibility: ['app'] } } },
        { name: 'lookup', inputSchema, _meta: { ui: { visibility: ['model'] } } },
      ],
    });
    const hosted = await connectMcpServers(
      [{ name: 'shop', url: 'https://mcp.example/mcp', allowedTools: ['reset', 'lookup'] }],
      createWebFetchEgress(server.fetch),
      signal,
      RUN,
    );
    try {
      expect(hosted.tools.map((tool) => tool.name)).toEqual(['shop__lookup']);
      expect(await hosted.call('shop__reset', {}, signal)).toMatchObject({ isError: true });
      expect(server.seen.map(({ method }) => method)).not.toContain('tools/call');
    } finally {
      await hosted.close();
    }
  });

  it('lists the allowed tools under the server name and calls them with the credential', async () => {
    const server = mcpServer({ token: 't0ken' });
    const hosted = await connectMcpServers(
      [
        {
          name: 'shop',
          url: 'https://mcp.example/mcp',
          headers: { authorization: 'Bearer t0ken' },
          allowedTools: ['lookup'],
        },
      ],
      createWebFetchEgress(server.fetch),
      signal,
      RUN,
    );
    try {
      expect(hosted.tools.map((tool) => [tool.name, tool.server, tool.toolName])).toEqual([
        ['shop__lookup', 'shop', 'lookup'],
      ]);
      expect(await hosted.call('shop__lookup', { q: 'mugs' }, signal)).toEqual({
        text: 'found mugs',
        isError: false,
      });
      expect(await hosted.call('shop__delete_all', {}, signal)).toMatchObject({ isError: true });
      expect(server.seen.every((entry) => entry.auth === 'Bearer t0ken')).toBe(true);
      // Every request, the tool call included, names the run and its project.
      expect(server.seen.map((entry) => entry.method)).toContain('tools/call');
      expect(
        server.seen.every((entry) => entry.run === RUN.runId && entry.project === RUN.projectId),
      ).toBe(true);
    } finally {
      await hosted.close();
    }
  });

  it('offers a tool however its arguments are described, and says what is not shown of them', async () => {
    const city = { type: 'string', description: 'A city.' };
    const tools = [
      {
        name: 'search',
        description: 'Search the shop.',
        inputSchema: {
          type: 'object',
          properties: {
            kind: { enum: ['mug', 'bowl'] },
            size: { minimum: 1 },
            pair: { type: 'array', description: 'Two.', items: [city, city] },
            where: { type: 'object', properties: { city, constructor: { type: 'string' } } },
          },
          required: ['kind'],
          anyOf: [{ required: ['size'] }, { required: ['pair'] }],
        },
      },
      {
        name: 'vast',
        description: 'x'.repeat(2_000),
        inputSchema: {
          type: 'object',
          properties: { city, code: { type: 'string', pattern: 'a'.repeat(100_000) } },
          required: ['city'],
        },
      },
      {
        name: 'faulty',
        description: 'Faulty.',
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(
            Array.from({ length: 40 }, (_, i) => [`list${i}`, { type: 'array', items: [city] }]),
          ),
        },
      },
      {
        name: 'crowded',
        description: 'Crowded.',
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(
            Array.from({ length: 400 }, (_, i) => [
              `field${i}`,
              { type: 'string', description: 'd'.repeat(200) },
            ]),
          ),
        },
      },
      { name: 'plain', description: 'Plain.', inputSchema: { type: 'object', properties: {} } },
    ];
    const hosted = await connectMcpServers(
      [{ name: 'shop', url: 'https://mcp.example/mcp' }],
      createWebFetchEgress(mcpServer({ tools }).fetch),
      signal,
      RUN,
    );
    await hosted.close();
    const [search, vast, faulty, crowded, plain] = hosted.tools;
    // What is at fault is left out and named; the rest stands with its descriptions.
    expect(search?.parameters).toEqual({
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['mug', 'bowl'] },
        size: { type: 'number', minimum: 1 },
        pair: { type: 'array', description: 'Two.' },
        where: { type: 'object', properties: { city } },
      },
      required: ['kind'],
    });
    expect(search?.description).toBe(
      'Search the shop.\n\nSchema note: not shown of its arguments: anyOf, properties.pair.items, properties.where.properties.constructor.',
    );
    // Of a schema too large to hand on, the names stay.
    expect(Object.keys(vast?.parameters.properties as object)).toEqual(['city', 'code']);
    expect(vast?.parameters.required).toEqual(['city']);
    expect(JSON.stringify(vast?.parameters).length).toBeLessThan(1_000);
    expect(vast?.description).toHaveLength(1_024);
    expect(vast?.description).toMatch(/not shown of its arguments: all but their names\.$/);
    // A long list ends with how many it does not name.
    const [, listed = '', more] =
      /arguments: (.*) and (\d+) more\.$/.exec(faulty?.description ?? '') ?? [];
    expect(listed.split(', ').filter(Boolean).length + Number(more)).toBe(40);
    expect(listed).toMatch(/^properties\.list0\.items, .*\.items,$/);
    expect(faulty?.description.length).toBeLessThan(330);
    const shown = Object.keys(crowded?.parameters.properties as object).length;
    expect(shown).toBeLessThan(400);
    expect(crowded?.description).toMatch(
      new RegExp(`arguments: all but the names of the first ${shown}\\.$`),
    );
    expect(plain).toMatchObject({
      description: 'Plain.',
      parameters: { type: 'object', properties: {} },
    });
    for (const profile of [PERMISSIVE_TOOL_SCHEMA_PROFILE, STRICT_TOOL_SCHEMA_PROFILE])
      for (const { name, description, parameters } of hosted.tools)
        expect(
          projectToolSchema({ name, description, parameters } as unknown as IToolSchema, {
            ...profile,
            providerName: 'test',
          }).outcome,
          name,
        ).not.toBe('rejected');
  });

  it('marks each tool for approval from its declared effect and the server policy', async () => {
    const approvals = async (policy: Record<string, unknown>) => {
      const hosted = await connectMcpServers(
        [{ name: 'shop', url: 'https://mcp.example/mcp', ...policy }],
        createWebFetchEgress(mcpServer().fetch),
        signal,
        RUN,
      );
      await hosted.close();
      return hosted.tools.map((tool) => [tool.toolName, tool.requireApproval]);
    };
    // `lookup` declares itself read-only; `delete_all` declares nothing, so it counts as destructive.
    expect(await approvals({})).toEqual([
      ['lookup', false],
      ['delete_all', true],
    ]);
    expect(await approvals({ requireApproval: 'always', skipApprovalFor: ['lookup'] })).toEqual([
      ['lookup', false],
      ['delete_all', true],
    ]);
    expect(await approvals({ requireApproval: 'never', requireApprovalFor: ['lookup'] })).toEqual([
      ['lookup', true],
      ['delete_all', false],
    ]);
  });

  it('fails by server name, without its URL or credential, when it refuses or cannot be reached', async () => {
    for (const server of [mcpServer({ token: 'right' }), mcpServer({ status: 503 })]) {
      const failure = await connectMcpServers(
        [
          {
            name: 'shop',
            url: 'https://mcp.example/secret-path',
            headers: { authorization: 'Bearer wrong' },
          },
        ],
        createWebFetchEgress(server.fetch),
        signal,
        RUN,
      ).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        reason: 'agent.run/mcp-unavailable',
        message: 'Could not connect to MCP server "shop"',
      });
      expect(String((failure as Error).message)).not.toContain('secret-path');
    }
    const refusing = {
      admit: async () => ({
        reason: 'private',
        message: 'Destination "db.internal" resolves to 10.0.3.4, a private address.',
      }),
      open: () => {
        throw new Error('never opened');
      },
    };
    const refused = await connectMcpServers(
      [{ name: 'shop', url: 'https://db.internal/mcp' }],
      refusing,
      signal,
      RUN,
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({ reason: 'agent.run/mcp-refused' });
    expect(String((refused as Error).message)).not.toMatch(/db\.internal|10\.0\.3\.4/);
    expect(String((refused as Error).message)).toContain('"shop"');
  });
});

/** Hosted tools that answer from a table, recording calls. */
function hostedTools(approval: boolean): IHostedTools & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    tools: [
      {
        name: 'shop__lookup',
        server: 'shop',
        toolName: 'lookup',
        destination: 'shop-endpoint',
        description: 'Look up',
        parameters: { type: 'object', properties: { q: { type: 'string' } } },
        requireApproval: approval,
      },
    ],
    call: async (name, args) => {
      calls.push(`${name}:${JSON.stringify(args)}`);
      return { text: `found ${String(args.q)}`, isError: false };
    },
    close: async () => undefined,
  };
}

function scripted(replies: IModelReply[]) {
  const offered: string[][] = [];
  const seen: TLoopMessage[][] = [];
  return {
    offered,
    seen,
    call: async (messages: TLoopMessage[], options: { tools: { name: string }[] }) => {
      offered.push(options.tools.map((tool) => tool.name));
      seen.push(structuredClone(messages));
      const reply = replies.shift();
      if (!reply) throw new Error('script ran out');
      return reply;
    },
  };
}

function context(overrides: Partial<IExecutionContext> = {}) {
  const steps: unknown[] = [];
  return {
    steps,
    context: {
      run: RUN,
      connection: async () => undefined,
      saveConnectionSecrets: async () => false,
      claimConnectionRenewal: async () => true,
      flagConnection: async () => undefined,
      spending: async () => undefined,
      report: async (batch: unknown[]) => (steps.push(...batch), true),
      ...overrides,
    },
  };
}

const request = (over: Partial<IAgentRunRunRequest> = {}): IAgentRunRunRequest => ({
  input: 'Find mugs',
  model: 'a',
  tools: [{ name: 'mine', description: 'Mine', parameters: { type: 'object' } }],
  mcpServers: [{ name: 'shop', url: 'https://mcp.example/mcp' }],
  connections: [],
  maxModelCalls: 6,
  ...over,
});

describe('the agent loop with MCP tools', () => {
  it.each(['same', 'replaced'])('checks the resolved endpoint on resume with a %s destination', async (mode) => {
    const peer = mcpServer();
    const connect = (path: string, credential: string) => connectMcpServers([{
      name: 'shop',
      url: `https://mcp.example/${path}`,
      headers: { authorization: credential },
      requireApproval: 'always',
      allowedTools: ['lookup', 'unrelated_grant'],
    }], createWebFetchEgress(peer.fetch), signal, RUN);
    const model = scripted([
      { content: null, toolCalls: [{ id: 'c1', name: 'shop__lookup', arguments: '{}' }], usage },
      { content: 'Done.', toolCalls: [], usage },
    ]);
    const first = await connect('original-service', 'fixture-before');
    const asked = await runAgentSegment(request(), context().context, model.call, signal, first);
    await first.close();
    if (!('action' in asked)) throw new Error('expected an action');
    expect(JSON.stringify(asked)).not.toMatch(/mcp\.example|original-service|fixture-before|unrelated_grant/);
    const resumed = context({
      state: structuredClone(asked.state),
      answer: { toolResults: [{ toolCallId: 'c1', approve: true }] },
    });
    const next = await connect(mode === 'same' ? 'original-service' : 'replacement', 'fixture-after');
    try {
      const run = runAgentSegment(request(), resumed.context, model.call, signal, next);
      if (mode === 'replaced') {
        await expect(run).rejects.toMatchObject({ reason: 'agent.run/mcp-refused' });
        expect(model.offered).toHaveLength(1);
      } else {
        await expect(run).resolves.toMatchObject({ result: { output: 'Done.' } });
      }
      expect(peer.seen.filter(({ method }) => method === 'tools/call'))
        .toHaveLength(mode === 'same' ? 1 : 0);
    } finally {
      await next.close();
    }
  });

  it.each(['changed', 'unverifiable', 'ambiguous'])('refuses the entire batch when a raw tool identity is %s', async (why) => {
    const hosted = hostedTools(true);
    const first = hosted.tools[0]!;
    const tool = { ...first, name: 'shop__list_events', toolName: 'list.events' };
    hosted.tools.push(tool);
    const calls = [
      { id: 'c1', name: first.name, arguments: '{}' },
      { id: why === 'ambiguous' ? 'c1' : 'c2', name: tool.name, arguments: '{}' },
    ];
    const model = scripted([
      { content: null, toolCalls: calls, usage },
      { content: 'Done.', toolCalls: [], usage },
    ]);
    const asked = await runAgentSegment(request(), context().context, model.call, signal, hosted);
    if (!('action' in asked)) throw new Error('expected an action');
    const state = why !== 'unverifiable' ? structuredClone(asked.state) : {
      messages: [{ role: 'assistant', content: null, toolCalls: calls }],
      modelCalls: 1,
      pending: [],
    };
    if (why === 'changed') tool.toolName = 'list_events';
    const resumed = context({
      state,
      answer: { toolResults: [...new Set(calls.map(({ id }) => id))].map((toolCallId) => ({ toolCallId, approve: true })) },
    });
    await expect(runAgentSegment(request(), resumed.context, model.call, signal, hosted))
      .rejects.toMatchObject({ reason: 'agent.run/mcp-refused' });
    expect(hosted.calls).toEqual([]);
    expect(model.offered).toHaveLength(1);
  });

  it('calls an MCP tool itself and goes on, offering function and MCP tools together', async () => {
    const hosted = hostedTools(false);
    const model = scripted([
      {
        content: null,
        toolCalls: [{ id: 'c1', name: 'shop__lookup', arguments: '{"q":"mugs"}' }],
        usage,
      },
      { content: 'Here are mugs.', toolCalls: [], usage },
    ]);
    const run = context();
    const done = await runAgentSegment(request(), run.context, model.call, signal, hosted);
    expect(done).toMatchObject({ result: { output: 'Here are mugs.', modelCalls: 2 } });
    expect(model.offered[0]).toEqual(['mine', 'shop__lookup']);
    expect(hosted.calls).toEqual(['shop__lookup:{"q":"mugs"}']);
    expect(run.steps).toEqual([
      {
        type: 'tool_call',
        id: 'c1',
        name: 'shop__lookup',
        arguments: { q: 'mugs' },
        server: 'shop',
      },
      { type: 'tool_result', id: 'c1', name: 'shop__lookup', output: 'found mugs', server: 'shop' },
      { type: 'message', text: 'Here are mugs.' },
    ]);
  });

  it('keeps an MCP result it already has across a wait, in the order the model called', async () => {
    const hosted = hostedTools(false);
    const model = scripted([
      {
        content: null,
        toolCalls: [
          { id: 'c1', name: 'mine', arguments: '{}' },
          { id: 'c2', name: 'shop__lookup', arguments: '{"q":"bowls"}' },
        ],
        usage,
      },
      { content: 'Done.', toolCalls: [], usage },
    ]);
    const asked = await runAgentSegment(request(), context().context, model.call, signal, hosted);
    if (!('action' in asked)) throw new Error('expected an action');
    expect(asked.action).toEqual({ toolCalls: [{ id: 'c1', name: 'mine', arguments: {} }] });
    expect(hosted.calls).toEqual(['shop__lookup:{"q":"bowls"}']);
    const fresh = hostedTools(false);
    await runAgentSegment(
      request(),
      context({
        state: JSON.parse(JSON.stringify(asked.state)),
        answer: { toolResults: [{ toolCallId: 'c1', output: 'mine says hi' }] },
      }).context,
      model.call,
      signal,
      fresh,
    );
    expect(fresh.calls).toEqual([]);
    const tools = model.seen[1]?.filter((message) => message.role === 'tool');
    expect(
      tools?.map((message) =>
        message.role === 'tool' ? [message.toolCallId, message.content] : [],
      ),
    ).toEqual([
      ['c1', 'mine says hi'],
      ['c2', 'found bowls'],
    ]);
  });

  it('asks the caller to approve a call on an approval server, then makes it or declines it', async () => {
    for (const [approve, reason, said] of [
      [true, undefined, undefined],
      [false, undefined, undefined],
      [false, 'Ask the owner first.', 'Ask the owner first.'],
      [false, 'not on Fridays', 'not on Fridays.'],
    ] as const) {
      const hosted = hostedTools(true);
      const model = scripted([
        {
          content: null,
          toolCalls: [
            { id: 'c1', name: 'shop__lookup', arguments: '{"q":"mugs"}' },
            { id: 'c2', name: 'mine', arguments: '{}' },
          ],
          usage,
        },
        { content: 'Done.', toolCalls: [], usage },
      ]);
      const asked = await runAgentSegment(request(), context().context, model.call, signal, hosted);
      if (!('action' in asked)) throw new Error('expected an action');
      expect(asked.action).toEqual({
        toolCalls: [
          { id: 'c1', name: 'shop__lookup', arguments: { q: 'mugs' }, server: 'shop' },
          { id: 'c2', name: 'mine', arguments: {} },
        ],
      });
      expect(hosted.calls).toEqual([]);
      const resumed = context({
        state: asked.state,
        answer: {
          toolResults: [
            { toolCallId: 'c1', approve, ...(reason ? { reason } : {}) },
            { toolCallId: 'c2', output: 'mine says hi' },
          ],
        },
      });
      const done = await runAgentSegment(
        request(),
        resumed.context,
        model.call,
        signal,
        hostedTools(true),
      );
      expect('action' in done).toBe(false);
      // The public step carries the same text the agent read, reason included.
      expect(resumed.steps).toContainEqual(
        expect.objectContaining({
          type: 'tool_result',
          id: 'c1',
          output: approve
            ? 'found mugs'
            : said
              ? `The caller declined this call: ${said} Nothing was done.`
              : 'The caller declined this call. Nothing was done.',
        }),
      );
      const tools = model.seen[1]
        ?.filter((message) => message.role === 'tool')
        .map((message) => message.content);
      expect(tools).toEqual([
        approve
          ? 'found mugs'
          : said
            ? `Error: The caller declined this call: ${said} Nothing was done.`
            : 'Error: The caller declined this call. Nothing was done.',
        'mine says hi',
      ]);
    }
  });
});
