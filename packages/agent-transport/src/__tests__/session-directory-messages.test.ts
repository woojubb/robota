/**
 * Clients list the host's sessions, start a new one and switch to another over the wire. The
 * host owns the directory; the protocol correlates the listing and carries a refusal's code and reason.
 */

import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';
import { describe, expect, it, vi } from 'vitest';

import { createSessionMessageHandler } from '../session-message-handler.js';
import { recordFrames } from './recorded-frames.js';

import type { TClientMessage } from '../wire-messages.js';
import type {
  ISessionDirectory,
  ISessionListing,
  TSessionChangeRefusalCode,
  TSessionDeleteRefusalCode,
} from '@robota-sdk/agent-interface/session';

const listing: ISessionListing = {
  currentSessionId: 'session-1',
  sessions: [
    {
      id: 'session-1',
      cwd: '/repo',
      updatedAt: '2026-09-26T00:00:00.000Z',
      messageCount: 2,
      preview: 'hello',
    },
  ],
  unreadableSessionIds: ['session-broken'],
};

function createDirectory(overrides: Partial<ISessionDirectory> = {}): ISessionDirectory {
  return {
    listSessions: vi.fn(() => listing),
    switchSession: vi.fn(async () => undefined),
    newSession: vi.fn(async () => undefined),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    ...overrides,
  };
}

function attach(options: { directory?: ISessionDirectory; role?: 'drive' | 'observe' }) {
  const { sent, received, deliver } = recordFrames();
  const { onMessage } = createSessionMessageHandler({
    session: createTestInteractiveSession(),
    deliver,
    ...(options.directory ? { sessionDirectory: options.directory } : {}),
    ...(options.role ? { role: options.role } : {}),
  });
  return {
    sent,
    received,
    send: (message: TClientMessage) => onMessage(JSON.stringify(message)),
  };
}

/** The shape `SessionChangeRefusal` (agent-framework) has; this package cannot import the class. */
function refusal(code: TSessionChangeRefusalCode, message: string): Error {
  return Object.assign(new Error(message), { name: 'SessionChangeRefusal', code });
}

/** The shape `SessionDeleteRefusal` (agent-framework) has; this package cannot import the class. */
function deleteRefusal(code: TSessionDeleteRefusalCode, message: string): Error {
  return Object.assign(new Error(message), { name: 'SessionDeleteRefusal', code });
}

describe('session directory messages', () => {
  it('answers list-sessions with the host listing, correlated by requestId', () => {
    const client = attach({ directory: createDirectory() });
    client.send({ type: 'list-sessions', requestId: 'r1' });
    expect(client.sent).toEqual([{ type: 'sessions', requestId: 'r1', listing }]);
  });

  it('answers not_available when the host has no session directory', () => {
    const client = attach({});
    client.send({ type: 'list-sessions', requestId: 'r1' });
    expect(client.sent).toEqual([
      {
        type: 'sessions_error',
        requestId: 'r1',
        code: 'not_available',
        message: 'Session listing is not available on this host.',
      },
    ]);
  });

  it('answers list_failed with the reason when the listing throws', () => {
    const directory = createDirectory({
      listSessions: vi.fn(() => {
        throw new Error('session store unreadable');
      }),
    });
    const client = attach({ directory });
    client.send({ type: 'list-sessions', requestId: 'r1' });
    expect(client.sent).toEqual([
      {
        type: 'sessions_error',
        requestId: 'r1',
        code: 'list_failed',
        message: 'session store unreadable',
      },
    ]);
  });

  it('switches by id and answers nothing itself — session_switched from its session is the signal', async () => {
    const directory = createDirectory({ getCurrentSessionId: () => 'session-3' });
    const client = attach({ directory });
    client.send({ type: 'switch-session', sessionId: 'session-2', requestId: 'r2' });
    // A change is answered after the changes asked for before it.
    client.send({ type: 'new-session', requestId: 'next', acknowledge: true });
    expect(await client.received(1)).toEqual([
      { type: 'session_change_succeeded', requestId: 'next', sessionId: 'session-3' },
    ]);
    expect(directory.switchSession).toHaveBeenCalledExactlyOnceWith('session-2');
  });

  it('acknowledges an empty session reuse and a real switch with their confirmed IDs', async () => {
    let currentSessionId = listing.currentSessionId;
    const directory = createDirectory({
      getCurrentSessionId: () => currentSessionId,
      listSessions: () => {
        throw new Error('The saved session catalog is temporarily unavailable.');
      },
      switchSession: async (id) => {
        currentSessionId = id;
      },
    });
    const client = attach({ directory });
    client.send({ type: 'new-session', requestId: 'reuse', acknowledge: true });
    await client.received(1);
    client.send({
      type: 'switch-session',
      sessionId: 'session-2',
      requestId: 'move',
      acknowledge: true,
    });
    expect(await client.received(2)).toEqual([
      { type: 'session_change_succeeded', requestId: 'reuse', sessionId: 'session-1' },
      { type: 'session_change_succeeded', requestId: 'move', sessionId: 'session-2' },
    ]);
  });

  it('does not run an opt-in change that cannot be acknowledged', async () => {
    const switched = Promise.withResolvers<void>();
    const directory = createDirectory({ switchSession: async () => switched.resolve() });
    const client = attach({ directory });
    client.send({ type: 'new-session', acknowledge: true });
    client.send({ type: 'new-session', requestId: 'missing-binding', acknowledge: true });
    // Changes run in the order they were asked for.
    client.send({ type: 'switch-session', sessionId: 'session-2' });
    await switched.promise;
    expect(directory.newSession).not.toHaveBeenCalled();
    expect(client.sent).toEqual([
      { type: 'protocol_error', message: 'Session acknowledgment requires a requestId.' },
      {
        type: 'session_change_failed',
        code: 'not_available',
        message: 'This host cannot acknowledge a session change.',
        requestId: 'missing-binding',
      },
    ]);
  });

  it('delivers a declared refusal as session_change_failed with its code and the requestId', async () => {
    const directory = createDirectory({
      switchSession: vi.fn(async () => {
        throw refusal('prompt_pending', 'Answer the pending prompt first.');
      }),
    });
    const client = attach({ directory });
    client.send({ type: 'switch-session', sessionId: 'session-2', requestId: 'r2' });
    expect(await client.received(1)).toEqual([
      {
        type: 'session_change_failed',
        code: 'prompt_pending',
        message: 'Answer the pending prompt first.',
        requestId: 'r2',
      },
    ]);
  });

  it('delivers any other error as code failed with its message, and omits an absent requestId', async () => {
    const directory = createDirectory({
      switchSession: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    const client = attach({ directory });
    client.send({ type: 'switch-session', sessionId: 'session-2' });
    expect(await client.received(1)).toEqual([
      { type: 'session_change_failed', code: 'failed', message: 'disk full' },
    ]);
  });

  it('starts a new session, and reports a refusal the same way', async () => {
    const newSession = vi
      .fn<ISessionDirectory['newSession']>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(refusal('limit', 'Four sessions are live already.'));
    const client = attach({ directory: createDirectory({ newSession }) });
    client.send({ type: 'new-session' });
    client.send({ type: 'new-session', requestId: 'r3' });
    expect(await client.received(1)).toEqual([
      {
        type: 'session_change_failed',
        code: 'limit',
        message: 'Four sessions are live already.',
        requestId: 'r3',
      },
    ]);
    expect(newSession).toHaveBeenCalledTimes(2);
  });

  it('answers not_available to a switch or new session on a host without a directory', () => {
    const client = attach({});
    client.send({ type: 'switch-session', sessionId: 'session-2', requestId: 'r4' });
    client.send({ type: 'new-session' });
    const message = 'Sessions cannot be switched on this host.';
    expect(client.sent).toEqual([
      { type: 'session_change_failed', code: 'not_available', message, requestId: 'r4' },
      { type: 'session_change_failed', code: 'not_available', message },
    ]);
  });

  it('lets an observer list sessions but never start or switch one', async () => {
    const directory = createDirectory({ getCurrentSessionId: () => 'session-3' });
    const observer = attach({ directory, role: 'observe' });
    observer.send({ type: 'list-sessions', requestId: 'r1' });
    observer.send({ type: 'switch-session', sessionId: 'session-2' });
    observer.send({ type: 'new-session' });
    // The directory runs changes in the order they were asked for.
    const driver = attach({ directory });
    driver.send({
      type: 'switch-session',
      sessionId: 'session-3',
      requestId: 'r2',
      acknowledge: true,
    });
    await driver.received(1);
    expect(observer.sent).toEqual([
      { type: 'sessions', requestId: 'r1', listing },
      { type: 'protocol_error', message: 'Not permitted for an observer: switch-session' },
      { type: 'protocol_error', message: 'Not permitted for an observer: new-session' },
    ]);
    expect(directory.switchSession).toHaveBeenCalledExactlyOnceWith('session-3');
    expect(directory.newSession).not.toHaveBeenCalled();
  });
});

describe('rename-session', () => {
  it('renames and answers session_renamed_in_list, correlated by requestId', async () => {
    const directory = createDirectory();
    const client = attach({ directory });
    client.send({
      type: 'rename-session',
      sessionId: 'session-2',
      name: 'Renamed',
      requestId: 'r1',
    });
    expect(await client.received(1)).toEqual([
      { type: 'session_renamed_in_list', requestId: 'r1', sessionId: 'session-2', name: 'Renamed' },
    ]);
    expect(directory.renameSession).toHaveBeenCalledExactlyOnceWith('session-2', 'Renamed');
  });

  it('answers session_rename_failed with the reason when the directory refuses', async () => {
    const directory = createDirectory({
      renameSession: vi.fn(async () => {
        throw new Error('No session session-2 in this workspace.');
      }),
    });
    const client = attach({ directory });
    client.send({ type: 'rename-session', sessionId: 'session-2', name: 'x', requestId: 'r1' });
    expect(await client.received(1)).toEqual([
      {
        type: 'session_rename_failed',
        requestId: 'r1',
        message: 'No session session-2 in this workspace.',
      },
    ]);
  });

  it('answers not_available on a host without a directory', () => {
    const client = attach({});
    client.send({ type: 'rename-session', sessionId: 'session-2', name: 'x', requestId: 'r1' });
    expect(client.sent).toEqual([
      {
        type: 'session_rename_failed',
        requestId: 'r1',
        message: 'Sessions cannot be renamed on this host.',
      },
    ]);
  });

  it('refuses an observer', async () => {
    const directory = createDirectory();
    const observer = attach({ directory, role: 'observe' });
    observer.send({ type: 'rename-session', sessionId: 'session-2', name: 'x', requestId: 'r1' });
    expect(observer.sent).toEqual([
      { type: 'protocol_error', message: 'Not permitted for an observer: rename-session' },
    ]);
    expect(directory.renameSession).not.toHaveBeenCalled();
  });
});

describe('delete-session round-trip', () => {
  it('deletes and answers session_deleted, correlated by requestId', async () => {
    const directory = createDirectory();
    const client = attach({ directory });
    client.send({ type: 'delete-session', sessionId: 'session-2', requestId: 'r1' });
    expect(await client.received(1)).toEqual([
      { type: 'session_deleted', requestId: 'r1', sessionId: 'session-2' },
    ]);
    expect(directory.deleteSession).toHaveBeenCalledExactlyOnceWith('session-2');
  });

  it('answers session_delete_failed with the refusal code and reason', async () => {
    const directory = createDirectory({
      deleteSession: vi.fn(async () => {
        throw deleteRefusal('live_elsewhere', 'Another client is on this session.');
      }),
    });
    const client = attach({ directory });
    client.send({ type: 'delete-session', sessionId: 'session-2', requestId: 'r1' });
    expect(await client.received(1)).toEqual([
      {
        type: 'session_delete_failed',
        requestId: 'r1',
        code: 'live_elsewhere',
        message: 'Another client is on this session.',
      },
    ]);
  });

  it('reports code failed for an error that is not a declared delete refusal', async () => {
    const directory = createDirectory({
      deleteSession: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    const client = attach({ directory });
    client.send({ type: 'delete-session', sessionId: 'session-2', requestId: 'r1' });
    expect(await client.received(1)).toEqual([
      { type: 'session_delete_failed', requestId: 'r1', code: 'failed', message: 'disk full' },
    ]);
  });

  it('answers not_available on a host without a directory', () => {
    const client = attach({});
    client.send({ type: 'delete-session', sessionId: 'session-2', requestId: 'r1' });
    expect(client.sent).toEqual([
      {
        type: 'session_delete_failed',
        requestId: 'r1',
        code: 'not_available',
        message: 'Sessions cannot be deleted on this host.',
      },
    ]);
  });

  it('refuses an observer', async () => {
    const directory = createDirectory();
    const observer = attach({ directory, role: 'observe' });
    observer.send({ type: 'delete-session', sessionId: 'session-2', requestId: 'r1' });
    expect(observer.sent).toEqual([
      { type: 'protocol_error', message: 'Not permitted for an observer: delete-session' },
    ]);
    expect(directory.deleteSession).not.toHaveBeenCalled();
  });
});
