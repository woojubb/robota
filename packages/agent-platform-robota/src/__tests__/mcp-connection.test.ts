import { createWebFetchEgress } from '@robota-sdk/agent-mcp';
import {
  DomainError,
  type IConnectionSecret,
  type IExecutionContext,
} from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { createAgentRunCapability } from '../agent-run.js';
import {
  createMcpToolsCapability,
  mcpConnectionKind,
  needsApproval,
  resolveMcpConnections,
} from '../mcp-connection.js';
import { McpToolsExecutor } from '../mcp-tools.js';

const signal = new AbortController().signal;
const connections = [
  { name: 'catalog', kind: 'mcp' },
  { name: 'notes', kind: 'other' },
];
const CTX = { projectId: 'p_test', connections };

const stored: IConnectionSecret = {
  name: 'catalog',
  kind: 'mcp',
  config: { url: 'https://mcp.example/mcp', requireApproval: 'never', allowedTools: ['lookup'] },
  secrets: { authorization: 'Bearer t0ken' },
  updatedAt: '2026-12-07T00:00:00.000Z',
};

/** An MCP server behind fetch that lists two tools and checks a bearer token. */
function mcpFetch(token: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const message = (await request.json()) as { id?: number; method: string; params?: any };
    if (request.headers.get('authorization') !== `Bearer ${token}`)
      return new Response('unauthorized', { status: 401 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'test', version: '1' },
          }
        : {
            tools: [
              { name: 'lookup', description: 'Look up', inputSchema: { type: 'object' } },
              { name: 'delete_all', inputSchema: { type: 'object' } },
            ],
          };
    return Response.json({ jsonrpc: '2.0', id: message.id, result });
  };
}

function executionContext(found: IConnectionSecret | undefined): IExecutionContext {
  return {
    run: { projectId: 'p_test', runId: 'run-tools' },
    connection: async () => found,
    saveConnectionSecrets: async () => false,
    claimConnectionRenewal: async () => true,
    flagConnection: async () => undefined,
    spending: async () => undefined,
    report: async () => true,
  };
}

describe('the mcp connection kind', () => {
  it('keeps an https address, an allow list from text or an array, and header secrets', () => {
    expect(
      mcpConnectionKind.normalize(
        { url: 'https://mcp.example/mcp', allowedTools: 'lookup, search lookup' },
        { authorization: 'Bearer t' },
      ),
    ).toEqual({
      config: {
        url: 'https://mcp.example/mcp',
        requireApproval: 'destructive',
        allowedTools: ['lookup', 'search'],
      },
      secrets: { authorization: 'Bearer t' },
    });
    expect(
      mcpConnectionKind.normalize(
        {
          url: 'https://m.example',
          requireApproval: 'changes',
          requireApprovalFor: 'share',
          skipApprovalFor: ['draft', 'note'],
        },
        undefined,
      ),
    ).toEqual({
      config: {
        url: 'https://m.example',
        requireApproval: 'changes',
        requireApprovalFor: ['share'],
        skipApprovalFor: ['draft', 'note'],
      },
    });
    expect(
      mcpConnectionKind.normalize(
        { url: 'https://m.example', requireApproval: 'always', allowedTools: [] },
        undefined,
      ),
    ).toEqual({ config: { url: 'https://m.example', requireApproval: 'always' } });
  });

  it('refuses plain http, unknown fields, bad approval modes and bad header names', () => {
    for (const [config, secrets] of [
      [{ url: 'http://mcp.example/mcp' }, undefined],
      [{ url: 'https://mcp.example', token: 'x' }, undefined],
      [{ url: 'https://mcp.example', requireApproval: 'sometimes' }, undefined],
      [{ url: 'https://mcp.example', requireApprovalFor: 'a', skipApprovalFor: 'a b' }, undefined],
      [{ url: 'https://mcp.example' }, { 'bad header': 'x' }],
      [{ url: 'https://mcp.example' }, { 'Robota-Run-Id': 'forged' }],
    ] as const) {
      expect(() => mcpConnectionKind.normalize(config, secrets as never)).toThrow(DomainError);
    }
  });

  it('describes its fields and secrets for a generic form', () => {
    const view = mcpConnectionKind.describe();
    expect(view.fields.map((field) => field.key)).toEqual([
      'url',
      'auth',
      'clientId',
      'scope',
      'allowedTools',
      'requireApproval',
      'requireApprovalFor',
      'skipApprovalFor',
    ]);
    expect(view.secrets.example).toBe('authorization');
  });
});

describe('which MCP calls wait for approval', () => {
  const readOnly = { readOnlyHint: true };
  const additive = { readOnlyHint: false, destructiveHint: false };
  const destructive = { destructiveHint: true };

  it('reads the server hints by mode, counting a tool that declares nothing as destructive', () => {
    const table = (mode: 'destructive' | 'changes' | 'always' | 'never') =>
      [readOnly, additive, destructive, undefined].map((hints) =>
        needsApproval({ requireApproval: mode }, 't', hints),
      );
    expect(table('destructive')).toEqual([false, false, true, true]);
    expect(table('changes')).toEqual([false, true, true, true]);
    expect(table('always')).toEqual([true, true, true, true]);
    expect(table('never')).toEqual([false, false, false, false]);
    expect(needsApproval({}, 't', undefined)).toBe(true);
  });

  it("lets the project's own lists win over the mode and the hints", () => {
    const server = {
      requireApproval: 'never' as const,
      requireApprovalFor: ['share'],
      skipApprovalFor: ['wipe'],
    };
    expect(needsApproval(server, 'share', readOnly)).toBe(true);
    expect(needsApproval({ ...server, requireApproval: 'always' }, 'wipe', destructive)).toBe(
      false,
    );
  });
});

describe('agent.run@1 with project connections', () => {
  const capability = createAgentRunCapability({ models: ['a'], defaultModel: 'a' });

  it('takes the names of the project MCP connections', () => {
    expect(capability.normalize({ input: 'x', connections: ['catalog'] }, CTX)).toMatchObject({
      connections: ['catalog'],
      mcpServers: [],
    });
    expect(capability.describe().connectionKinds).toEqual(['mcp']);
  });

  it('refuses a missing connection, one of another kind, a clash with an inline server, or too many', () => {
    const inline = { name: 'catalog', url: 'https://mcp.example/mcp' };
    for (const raw of [
      { input: 'x', connections: ['missing'] },
      { input: 'x', connections: ['notes'] },
      { input: 'x', connections: ['catalog', 'catalog'] },
      { input: 'x', connections: ['catalog'], mcpServers: [inline] },
      {
        input: 'x',
        connections: ['catalog'],
        mcpServers: Array.from({ length: 5 }, (_, i) => ({ ...inline, name: `s${i}` })),
      },
    ]) {
      expect(() => capability.normalize(raw, CTX), JSON.stringify(raw).slice(0, 80)).toThrow(
        DomainError,
      );
    }
  });

  it('turns a stored connection into the server a segment connects to, and fails once it is gone', async () => {
    expect(await resolveMcpConnections(['catalog'], executionContext(stored))).toEqual([
      {
        name: 'catalog',
        url: 'https://mcp.example/mcp',
        headers: { authorization: 'Bearer t0ken' },
        allowedTools: ['lookup'],
        requireApproval: 'never',
      },
    ]);
    await expect(
      resolveMcpConnections(['catalog'], executionContext(undefined)),
    ).rejects.toMatchObject({
      reason: 'agent.run/connection-missing',
    });
  });
});

describe('mcp.tools@1', () => {
  const capability = createMcpToolsCapability();

  it('names one MCP connection of the project', () => {
    expect(capability.normalize({ connection: 'catalog' }, CTX)).toEqual({ connection: 'catalog' });
    for (const raw of [
      {},
      { connection: 'missing' },
      { connection: 'notes' },
      { connection: 'catalog', x: 1 },
    ]) {
      expect(() => capability.normalize(raw, CTX)).toThrow(DomainError);
    }
  });

  it('lists the allowed tools of the server with the stored credential, and fails by name otherwise', async () => {
    const executor = new McpToolsExecutor(() => createWebFetchEgress(mcpFetch('t0ken')));
    expect(
      await executor.execute({ connection: 'catalog' }, signal, executionContext(stored)),
    ).toEqual({
      result: {
        server: 'catalog',
        tools: [{ name: 'lookup', description: 'Look up', parameters: { type: 'object' } }],
      },
      usage: { units: 1, detail: {}, status: 'reported' },
    });
    const wrong = new McpToolsExecutor(() => createWebFetchEgress(mcpFetch('other')));
    const failure = await wrong
      .execute({ connection: 'catalog' }, signal, executionContext(stored))
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: 'agent.run/mcp-unavailable' });
    expect(String((failure as Error).message)).not.toMatch(/t0ken|mcp\.example/);
    expect(new McpToolsExecutor(undefined).isAvailable()).toBe(false);
  });
});
