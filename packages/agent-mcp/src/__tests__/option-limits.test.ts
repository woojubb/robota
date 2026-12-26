/**
 * A limit a caller hands to this package is refused where it is taken, by the name the caller knows
 * it by, unless it is a whole number of milliseconds that a timer can hold.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LONGEST_TIMER_MS, sha256Hex } from '@robota-sdk/agent-core';

import { FakeSupervisorClock, fixtureTimeouts } from './supervisor-test-helpers.js';
import { HANG_ONLY_MS, HANG_ONLY_TIMEOUTS } from './fixtures/session-timeouts.js';
import { runMCPOAuthLogin } from '../client/oauth/login.js';
import { STATELESS_PROTOCOL_VERSION } from '../client/session-protocol.js';
import { openMcpSession } from '../client/session.js';
import { startOAuthCallbackServer } from '../node/oauth-callback.js';
import { createFileOAuthRefreshLock } from '../node/oauth-refresh-lock.js';
import { MCPConnectionSupervisor } from '../supervisor/connection.js';

import type { IMCPSession } from '../client/session.js';
import type { IMCPBackoffPolicy, IMCPTimeouts } from '../supervisor/connection.js';
import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/client';

const REFUSED = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, LONGEST_TIMER_MS + 1];

function refusalOf(option: string): object {
  return expect.objectContaining({
    name: 'ConfigurationError',
    message: expect.stringMatching(
      new RegExp(`^Configuration Error: ${option.replace('.', '\\.')} must be`),
    ),
  }) as object;
}

const CAPABILITIES = {
  tools: {},
  resources: {},
  extensions: { 'io.modelcontextprotocol/skills': {} },
};
const SKILL_URI = 'skill://team/demo/SKILL.md';
const SKILL_TEXT = '# Demo';
const SKILL = {
  uri: SKILL_URI,
  frontmatter: { name: 'demo', description: 'A demo workflow' },
  resources: [
    { uri: SKILL_URI, size: SKILL_TEXT.length, digest: `sha256:${sha256Hex(SKILL_TEXT)}` },
  ],
};

/**
 * A server in this process that records what it is sent. It is marked as a stdio carrier is, whose
 * failures are replaced by a fixed word: a refused limit must not be.
 */
function recordingTransport(): { readonly transport: Transport; readonly sent: string[] } {
  const sent: string[] = [];
  const answers: Record<string, object> = {
    initialize: {
      protocolVersion: '2025-06-18',
      capabilities: CAPABILITIES,
      serverInfo: { name: 'recording', version: '1.0.0' },
    },
    'server/discover': {
      resultType: 'complete',
      ttlMs: 0,
      cacheScope: 'private',
      supportedVersions: [STATELESS_PROTOCOL_VERSION],
      capabilities: CAPABILITIES,
    },
    'skills/get': { resultType: 'complete', ttlMs: 0, cacheScope: 'private', skill: SKILL },
    'resources/read': {
      resultType: 'complete',
      ttlMs: 0,
      cacheScope: 'private',
      contents: [{ uri: SKILL_URI, text: SKILL_TEXT }],
    },
  };
  const transport: Transport & { readonly sensitiveDiagnostics: true } = {
    sensitiveDiagnostics: true,
    start: async () => undefined,
    close: async () => transport.onclose?.(),
    send: async (message) => {
      if (!('method' in message)) return;
      sent.push(message.method);
      const result = answers[message.method];
      if (!('id' in message) || result === undefined) return;
      transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result } as JSONRPCMessage);
    },
  };
  return { transport, sent };
}

let session: IMCPSession | undefined;

afterEach(async () => {
  await session?.close();
  session = undefined;
});

describe('the limits of a supervisor', () => {
  const make = (timeouts: Partial<IMCPTimeouts>, backoff?: Partial<IMCPBackoffPolicy>) =>
    new MCPConnectionSupervisor({
      serverId: 'server-1',
      openSession: () => new Promise<never>(() => undefined),
      timeouts: fixtureTimeouts(timeouts),
      ...(backoff === undefined ? {} : { backoff }),
      clock: new FakeSupervisorClock(),
    });

  describe.each(['startupMs', 'perCallMs', 'globalDefaultMs', 'idleMs', 'toolCallMs'] as const)(
    'timeouts.%s',
    (name) => {
      it.each(REFUSED)('refuses %s', (value) => {
        expect(() => make({ [name]: value })).toThrow(refusalOf(`timeouts.${name}`));
      });

      it('takes the longest a timer holds', () => {
        expect(() => make({ [name]: LONGEST_TIMER_MS })).not.toThrow();
      });
    },
  );

  describe.each(['initialMs', 'maxMs'] as const)('backoff.%s', (name) => {
    it.each(REFUSED)('refuses %s', (value) => {
      expect(() => make({}, { [name]: value })).toThrow(refusalOf(`backoff.${name}`));
    });
  });

  it('does not retry an open refused for its limit', async () => {
    const clock = new FakeSupervisorClock();
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'server-1',
      openSession: () =>
        openMcpSession({
          serverId: 'server-1',
          transport: recordingTransport().transport,
          timeouts: { ...HANG_ONLY_TIMEOUTS, startupMs: 0 },
        }),
      timeouts: fixtureTimeouts(),
      clock,
    });
    await expect(supervisor.ensureConnected()).rejects.toMatchObject({ classification: 'config' });
    expect(supervisor.getState()).toMatchObject({ kind: 'failed', retry: 'manual-retry' });
  });
});

describe.each([
  ['negotiated', undefined],
  ['pinned', STATELESS_PROTOCOL_VERSION],
])('the limits of a %s session', (_era, protocolVersion) => {
  const open = (
    transport: Transport,
    timeouts: { readonly startupMs: number; readonly perCallMs: number } = HANG_ONLY_TIMEOUTS,
  ) =>
    openMcpSession({
      serverId: 'server-1',
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
      transport,
      timeouts,
    });

  describe.each(['startupMs', 'perCallMs'] as const)('timeouts.%s', (name) => {
    it.each(REFUSED)('refuses %s before anything is sent', async (value) => {
      const { transport, sent } = recordingTransport();
      await expect(open(transport, { ...HANG_ONLY_TIMEOUTS, [name]: value })).rejects.toEqual(
        refusalOf(`timeouts.${name}`),
      );
      expect(sent).toEqual([]);
    });
  });

  it.each(REFUSED)('refuses %s for one request before it is sent', async (value) => {
    const { transport, sent } = recordingTransport();
    session = await open(transport);
    const before = [...sent];

    await expect(session.discover({ maxPages: 1, perRequestTimeoutMs: value })).rejects.toEqual(
      refusalOf('perRequestTimeoutMs'),
    );
    await expect(session.callTool('echo', {}, { timeoutMs: value })).rejects.toEqual(
      refusalOf('timeoutMs'),
    );
    await expect(session.readResource('file:///a', { timeoutMs: value })).rejects.toEqual(
      refusalOf('timeoutMs'),
    );
    expect(sent).toEqual(before);
  });
});

describe('the limit of a Skills request', () => {
  it.each(REFUSED)('refuses %s and keeps the manifest it has', async (value) => {
    const { transport, sent } = recordingTransport();
    session = await openMcpSession({
      serverId: 'server-1',
      protocolVersion: STATELESS_PROTOCOL_VERSION,
      skills: true,
      transport,
      timeouts: HANG_ONLY_TIMEOUTS,
    });
    const skills = session.skills!;
    const entry = await skills.get(SKILL_URI, { timeoutMs: HANG_ONLY_MS });
    const before = [...sent];

    await expect(skills.list({ maxPages: 1, timeoutMs: value })).rejects.toEqual(
      refusalOf('timeoutMs'),
    );
    await expect(skills.get(SKILL_URI, { timeoutMs: value })).rejects.toEqual(
      refusalOf('timeoutMs'),
    );
    await expect(skills.read(entry, SKILL_URI, { timeoutMs: value })).rejects.toEqual(
      refusalOf('timeoutMs'),
    );
    expect(sent).toEqual(before);

    // Only a session that still has the manifest sends this read; without it the entry is refused.
    await expect(skills.read(entry, SKILL_URI, { timeoutMs: HANG_ONLY_MS })).resolves.toMatchObject(
      { text: SKILL_TEXT },
    );
    expect(sent).toEqual([...before, 'resources/read']);
  });
});

describe('the limits of an OAuth sign-in', () => {
  it.each(REFUSED)(
    'refuses a callbackTimeoutMs of %s before the network is asked',
    async (value) => {
      const ask = vi.fn();
      const never = vi.fn();
      await expect(
        runMCPOAuthLogin({
          securityIdentity: 'identity-1',
          serverUrl: 'https://mcp.example.test/mcp',
          config: {},
          store: { get: never, set: never, delete: never },
          lock: { withLock: never },
          network: { get: ask, post: ask },
          openBrowser: never,
          clientName: 'Test Client',
          callbackTimeoutMs: value,
        }),
      ).rejects.toEqual(refusalOf('callbackTimeoutMs'));
      expect(ask).not.toHaveBeenCalled();
    },
  );

  it.each(REFUSED)('refuses a listener timeoutMs of %s', async (value) => {
    const started = startOAuthCallbackServer({ expectedState: 's', timeoutMs: value });
    // A listener that started after all is closed, so that the failure of this case leaves none.
    started.then(
      (listener) => listener.close(),
      () => undefined,
    );
    await expect(started).rejects.toEqual(refusalOf('timeoutMs'));
  });

  describe.each(['timeoutMs', 'pollMs'] as const)('the refresh lock %s', (name) => {
    it.each(REFUSED)('refuses %s when the lock is made', (value) => {
      expect(() => createFileOAuthRefreshLock('unused', { [name]: value })).toThrow(
        refusalOf(name),
      );
    });
  });
});
