import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { createStreamableHttpAdapter, openMcpSession } from '@robota-sdk/agent-mcp';
import { createNodeHttpEgress } from '@robota-sdk/agent-mcp/node';
import { connectorPack } from '../agent.js';
import { parseRecipe } from '../config.js';

it('discovers an approved HTTP MCP tool, checks audience, hints and revocation before wire dispatch', async () => {
  let calls = 0,
    readOnly = true,
    granted = true;
  let searchAudience = 'model';
  const key = 'connector-secret-fixture';
  let answer = 'Found a document ' + key;
  const fixture = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    const rpc = JSON.parse(body);
    let result: unknown;
    if (rpc.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }
    if (rpc.method === 'initialize')
      result = {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'docs-fixture', version: '1' },
        capabilities: { tools: {} },
      };
    else if (rpc.method === 'tools/list')
      result = {
        tools: ['search', 'write', 'other', 'preview'].map((name) => ({
          name,
          description: 'Query fixture',
          _meta: { ui: { visibility: [name === 'preview' ? 'app' : searchAudience] } },
          inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
          annotations: {
            readOnlyHint: name !== 'write' && readOnly,
            destructiveHint: name === 'write',
          },
        })),
      };
    else if (rpc.method === 'tools/call') {
      calls++;
      result = { content: [{ type: 'text', text: answer }] };
    } else {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const addr = fixture.address();
  if (!addr || typeof addr === 'string') throw new Error('No listener');
  const c = {
    id: 'docs',
    url: 'https://docs.example.com/mcp',
    tools: ['search', 'write', 'preview'],
  };
  const url = 'http://127.0.0.1:' + addr.port + '/mcp';
  try {
    const production = createStreamableHttpAdapter({ egress: createNodeHttpEgress() });
    expect((await production.admit({ url })).ok).toBe(false);
    const open = async (_connector: unknown, token?: string) => {
      const adapter = createStreamableHttpAdapter({
        egress: createNodeHttpEgress({ policy: { allowedHosts: ['127.0.0.1'] } }),
      });
      const admission = await adapter.admit({ url, headers: { Authorization: 'Bearer ' + token } });
      if (!admission.ok) throw new Error(admission.reason);
      return openMcpSession({
        serverId: 'docs',
        transport: adapter.construct(admission.admitted),
        timeouts: { startupMs: 3000, perCallMs: 3000 },
      });
    };
    const tool = (
      await connectorPack(
        c,
        () => ({
          revision: 'fixture',
          tools: granted ? c.tools : [],
          bearerToken: key,
        }),
        open,
      )
    ).tools;
    expect(tool?.map((item) => item.getName())).toEqual(['docs_search']);
    expect(await tool![0].execute({ query: 'question' })).toMatchObject({
      success: true,
      data: 'Found a document [redacted]',
    });
    expect(calls).toBe(1);
    searchAudience = 'app';
    await expect(tool![0].execute({ query: 'app-only' })).rejects.toThrow(
      'Connector read unavailable',
    );
    searchAudience = 'model';
    answer = 'x'.repeat(65534) + key;
    const bounded = await tool![0].execute({ query: 'sized result' });
    expect(String(bounded.data).slice(-2)).toBe('[r');
    expect(String(bounded.data)).not.toContain(key);
    readOnly = false;
    await expect(tool![0].execute({ query: 'changed' })).rejects.toThrow(
      'Connector read unavailable',
    );
    readOnly = true;
    granted = false;
    await expect(tool![0].execute({ query: 'revoked' })).rejects.toThrow(
      'Connector permission withdrawn',
    );
    expect(calls).toBe(2);
  } finally {
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
  }
});
it('rejects code, credentials and unsupported inputs in a recipe', () => {
  for (const input of [
    { entrypoint: 'run' },
    {
      connectors: [{ id: 'docs', url: 'https://user:pw@docs.example.com/mcp', tools: ['search'] }],
    },
    { connectors: [{ id: 'docs', url: 'http://localhost/mcp', tools: ['search'] }] },
    { instructions: 'a'.repeat(65537) },
  ]) {
    expect(() => parseRecipe(JSON.stringify(input))).toThrow();
  }
});
