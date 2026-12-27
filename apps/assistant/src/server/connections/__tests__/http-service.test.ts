import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it } from 'vitest';

import { callPersonalTool, discoverMcp } from '../discovery';

it('negotiates a bearer session and receives an approved result from a Streamable HTTP server', async () => {
  const endpoint = 'https://calendar.example.com/mcp';
  const token = 'example-fixture-access';
  const received: string[] = [];
  const service = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => {
      const { id, method, params } = JSON.parse(body) as {
        id?: number; method: string; params?: Record<string, unknown>;
      };
      received.push(method);
      const headers = request.headers;
      if (request.url !== '/mcp' || request.method !== 'POST' ||
        headers.authorization !== 'Bearer ' + token ||
        (method !== 'initialize' && (headers['mcp-session-id'] !== 'calendar-session' ||
          headers['mcp-protocol-version'] !== '2025-11-25'))) {
        response.writeHead(401).end();
        return;
      }
      if (method === 'notifications/initialized') {
        response.writeHead(202).end();
        return;
      }
      const result = method === 'initialize'
        ? { protocolVersion: '2025-11-25', serverInfo: { name: 'Calendar', version: '1' }, capabilities: { tools: {} } }
        : method === 'tools/list'
          ? { tools: [{ name: 'list_events', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: JSON.stringify(params) }] };
      const payload = JSON.stringify({ jsonrpc: '2.0', id, result });
      if (method === 'initialize') response.setHeader('Mcp-Session-Id', 'calendar-session');
      if (method === 'tools/call')
        response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + payload + '\n\n');
      else response.writeHead(200, { 'Content-Type': 'application/json' }).end(payload);
    });
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  try {
    const address = service.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
    const loopback: typeof fetch = (url, options) => {
      if (url !== endpoint || options?.redirect !== 'manual') throw new Error('Unexpected destination');
      return fetch(`http://127.0.0.1:${address.port}/mcp`, options);
    };
    const catalog = await discoverMcp(endpoint, loopback, token);
    expect(catalog.tools.map(({ name }) => name)).toEqual(['list_events']);
    expect(received).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    const output = await callPersonalTool(endpoint, token, 'list_events', { day: 'Monday' }, () => true, loopback);
    expect(JSON.parse(output)).toEqual({ name: 'list_events', arguments: { day: 'Monday' } });
    expect(received.slice(3)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  } finally {
    await new Promise<void>((resolve) => service.close(() => resolve()));
  }
});
