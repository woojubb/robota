import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openMcpSession } from '../client/session.js';
import { STATELESS_PROTOCOL_VERSION } from '../client/session-protocol.js';
import { MCPDefinitionRegistry } from '../definition/registry.js';
import { MCPActivationAdmissionService } from '../mcp-activation.js';
import { createStdioAdapter } from '../node/stdio.js';

import type { Transport } from '@modelcontextprotocol/client';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mcp-stdio-start-limit-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

/** An admitted server that is started and never says a word. */
async function silentServer(startupMs: number | undefined): Promise<Transport> {
  const definition = {
    name: 'silent',
    source: 'project' as const,
    origin: 'fixture',
    transport: 'stdio' as const,
    command: process.execPath,
    args: ['server.mjs'],
    unsetVariables: [],
  };
  const { name, source, origin } = definition;
  const activation = new MCPDefinitionRegistry(
    [{ name, source, origin, status: 'resolved', definition, shadowed: [] }],
    { workspace: { repositoryKey: root, trustState: 'trusted', generation: 1 } },
  ).list()[0]!;
  const admission = new MCPActivationAdmissionService();
  admission.approve(activation);
  const adapter = createStdioAdapter({
    admission,
    authority: {
      allowedRoot: root,
      generation: '1',
      executables: [{ command: process.execPath, args: [['server.mjs']] }],
      ...(startupMs === undefined ? {} : { startupMs }),
    },
  });
  const admitted = await adapter.admit({ definition, activation });
  if (!admitted.ok) throw new Error(admitted.reason);
  const transport = adapter.construct(admitted.admitted);
  vi.spyOn(transport, 'start').mockResolvedValue();
  vi.spyOn(transport, 'send').mockResolvedValue();
  return transport;
}

describe.each([
  ['negotiated', undefined],
  ['pinned', STATELESS_PROTOCOL_VERSION],
])('the start limit of a %s stdio session', (_era, protocolVersion) => {
  it.each([
    ['its own where the authority names none', undefined, 60_000],
    ["the authority's where that is shorter", 20_000, 20_000],
    ["its own where the authority's is longer", 90_000, 60_000],
  ])('is %s', async (_case, authorityMs, limitMs) => {
    const transport = await silentServer(authorityMs);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const outcome = openMcpSession({
      serverId: 'silent',
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
      transport,
      timeouts: { startupMs: 60_000, perCallMs: 1_000 },
    })
      .catch((error: unknown) => error)
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(limitMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ kind: 'startup-timeout' });
  });
});
