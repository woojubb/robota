/**
 * The host hands its session directory to the WebSocket carrier once, and every connection can
 * list, start and switch the host's sessions through it.
 */

import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWsTransport } from '../ws-transport.js';
import { WsTransport } from '../ws-transport-configurable.js';

import { openWsClient } from './ws-test-client.js';

import type { ISessionDirectory, ISessionListing } from '@robota-sdk/agent-interface/session';
import type { TServerMessage } from '../../index';

const listing: ISessionListing = {
  currentSessionId: 'session-1',
  sessions: [],
  unreadableSessionIds: [],
};

function createDirectory(): ISessionDirectory {
  return {
    listSessions: vi.fn(() => listing),
    switchSession: vi.fn(async () => undefined),
    newSession: vi.fn(async () => undefined),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
  };
}

function mockSession(): ReturnType<typeof createTestInteractiveSession> {
  return Object.assign(createTestInteractiveSession(), {
    getMessages: vi.fn().mockReturnValue([]),
    getExecutionWorkspaceSnapshot: vi.fn().mockReturnValue({ entries: [] }),
    on: vi.fn(),
    off: vi.fn(),
  });
}

const started: WsTransport[] = [];
afterEach(async () => {
  while (started.length) await started.pop()!.stop();
});

describe('WsTransport session directory', () => {
  it('lets every connection list and switch the host sessions', async () => {
    const directory = createDirectory();
    const switched = new Promise<string>((resolve) =>
      vi.mocked(directory.switchSession).mockImplementation(async (id) => resolve(id)),
    );
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'session-directory regression test',
      sessionDirectory: directory,
    });
    transport.attach(mockSession());
    await transport.start();
    started.push(transport);

    const client = openWsClient(transport.boundPort);
    await client.opened;

    client.send({ type: 'list-sessions', requestId: 'r1' });
    client.send({ type: 'switch-session', sessionId: 'session-2' });
    expect(await switched).toBe('session-2');
    expect(await client.next('sessions')).toEqual([{ type: 'sessions', requestId: 'r1', listing }]);

    await client.close();
  });

  it('passes the directory through the adapter form as well', async () => {
    const directory = createDirectory();
    const created = new Promise<void>((resolve) =>
      vi.mocked(directory.newSession).mockImplementation(async () => resolve()),
    );
    const sent: TServerMessage[] = [];
    const transport = createWsTransport({
      send: (message) => sent.push(message),
      pendingBytes: () => 0,
      sessionDirectory: directory,
    });
    transport.attach(mockSession());
    await transport.start();

    transport.onMessage?.(JSON.stringify({ type: 'list-sessions', requestId: 'r1' }));
    transport.onMessage?.(JSON.stringify({ type: 'new-session' }));

    expect(sent).toEqual([{ type: 'sessions', requestId: 'r1', listing }]);
    await created;
    expect(directory.newSession).toHaveBeenCalledTimes(1);
    await transport.stop();
  });
});
