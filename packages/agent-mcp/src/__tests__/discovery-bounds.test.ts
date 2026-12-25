import { afterEach, describe, expect, it } from 'vitest';

import { HANG_ONLY_MS, HANG_ONLY_TIMEOUTS } from './fixtures/session-timeouts.js';
import { mockTools, startMockMcpServer } from './mock-mcp-server.js';
import { openMcpSession } from '../client/session.js';
import { admitHttpEndpoint, constructStreamableHttpTransport } from '../client/transport.js';

import type { IMockMcpServer } from './mock-mcp-server.js';
import type { IMCPSession } from '../client/session.js';
import type { IEgressPolicy } from '@robota-sdk/agent-core/node';
import { createNodeHttpEgress } from '../node/http-egress.js';

const LOOPBACK_POLICY: IEgressPolicy = { allowedHosts: ['127.0.0.1'] };

async function openSessionAgainst(server: IMockMcpServer): Promise<IMCPSession> {
  const admission = await admitHttpEndpoint(
    { url: server.url },
    { egress: createNodeHttpEgress({ policy: LOOPBACK_POLICY }) },
  );
  if (!admission.ok) {
    throw new Error(`test setup: admission unexpectedly refused: ${admission.reason}`);
  }
  const transport = constructStreamableHttpTransport(admission.admitted);
  return openMcpSession({
    serverId: 'mock-server',
    transport,
    timeouts: HANG_ONLY_TIMEOUTS,
  });
}

describe('MCP discovery bounds', () => {
  let server: IMockMcpServer | undefined;
  let session: IMCPSession | undefined;

  afterEach(async () => {
    await session?.close();
    await server?.close();
    session = undefined;
    server = undefined;
  });

  it('stops at the declared page bound with a named refusal instead of looping forever', async () => {
    server = await startMockMcpServer({
      capabilities: { tools: {} },
      tools: mockTools(2),
      pageSize: 1,
      // Every page carries a fresh nextCursor forever: the caller-owned bound is the only thing
      // that can end this loop.
      endlessCursor: true,
    });
    session = await openSessionAgainst(server);

    let caught: unknown;
    try {
      await session.discover({ maxPages: 3, perRequestTimeoutMs: HANG_ONLY_MS });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      name: 'MCPDiscoveryError',
      failure: { kind: 'page-bound-exceeded', domain: 'tools' },
    });

    const listRequests = server.requests.filter((r) => r.body?.['method'] === 'tools/list');
    // Exactly `maxPages` requests were made — the loop stopped before issuing a 4th.
    expect(listRequests).toHaveLength(3);
  });

  it('classifies a per-request timeout as its own failure, distinct from a page-bound refusal', async () => {
    server = await startMockMcpServer({
      capabilities: { tools: {} },
      tools: mockTools(1),
      listDelayMs: 300,
    });
    session = await openSessionAgainst(server);

    let caught: unknown;
    try {
      await session.discover({ maxPages: 5, perRequestTimeoutMs: 50 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      name: 'MCPDiscoveryError',
      failure: { kind: 'timeout', domain: 'tools' },
    });
  });

  it('projects only a validated result-size request from untrusted tool metadata', async () => {
    server = await startMockMcpServer({
      tools: [
        {
          name: 'large-result',
          inputSchema: { type: 'object', properties: {} },
          _meta: { 'anthropic/maxResultSizeChars': 40_000, credential: 'must-not-travel' },
        },
      ],
    });
    session = await openSessionAgainst(server);

    const discovery = await session.discover({ maxPages: 2, perRequestTimeoutMs: HANG_ONLY_MS });
    expect(discovery.tools.items[0]).toMatchObject({
      name: 'large-result',
      resultSizeMetadata: { kind: 'accepted', maxResultChars: 40_000 },
    });
    expect(JSON.stringify(discovery.tools.items)).not.toContain('must-not-travel');
  });
});
