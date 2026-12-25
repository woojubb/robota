/**
 * The full App on a wire channel. The session picker lists the host's sessions, and choosing
 * one asks the host to switch instead of building a new channel.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import App from '../App.js';
import { WireTuiChannel } from '../wire-tui-channel.js';
import { press, settle } from './helpers/ink-input.js';
import { renderApp } from './helpers/render-app.js';

import type { IAttachedSessionConnection } from '../attached-session-connection.js';
import type { ITuiCliAdapter } from '../tui-cli-adapter.js';
import type { TClientMessage, TServerMessage } from '@robota-sdk/agent-transport/client';

function scriptedConnection(): IAttachedSessionConnection & {
  sent: TClientMessage[];
  /** The host sends these, one after the other; resolves once the terminal has shown them. */
  push: (...messages: TServerMessage[]) => Promise<void>;
} {
  const listeners = new Set<(message: TServerMessage) => void>();
  const sent: TClientMessage[] = [];
  return {
    sent,
    send: (message) => {
      sent.push(message);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onClose: () => () => undefined,
    push: (...messages) =>
      settle(() => {
        for (const message of messages) {
          for (const listener of [...listeners]) listener(message);
        }
      }),
  };
}

function cliAdapter(settingsPath: string): ITuiCliAdapter {
  return {
    getUserSettingsPath: () => settingsPath,
    readSettings: () => ({}),
    reloadPluginCommandSource: vi.fn(),
    applyActiveModelChange: vi.fn().mockReturnValue({ applied: true }),
    getGitBranch: vi.fn().mockReturnValue(undefined),
    getProviderDisplayName: vi.fn((type: string) => type),
  };
}

function lastListRequestId(sent: readonly TClientMessage[]): string {
  const requests = sent.filter(
    (message): message is Extract<TClientMessage, { type: 'list-sessions' }> =>
      message.type === 'list-sessions',
  );
  return requests.at(-1)?.requestId ?? '';
}

describe('the full App attached to a host over the wire', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'agent-attached-app-'));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("lists the host's sessions in the picker and asks the host to switch", async () => {
    const link = scriptedConnection();
    const channel = new WireTuiChannel({ connection: link, driverId: 'attach:1' });
    const createChannel = vi.fn(() => channel);
    const view = await renderApp(
      <App
        cwd={cwd}
        createChannel={createChannel}
        requestSessionSwitch={(sessionId) => channel.requestSessionSwitch(sessionId)}
        cliAdapter={cliAdapter(join(cwd, 'settings.json'))}
      />,
    );
    try {
      expect(link.sent).toContainEqual(expect.objectContaining({ type: 'list-sessions' }));
      // `/resume` ran on the host, which routes the picker back to this terminal only.
      await link.push({
        type: 'ui_intent',
        event: { intent: { type: 'show-session-picker' }, requesterDriverId: 'attach:1' },
      });
      await link.push({
        type: 'sessions',
        requestId: lastListRequestId(link.sent),
        listing: {
          currentSessionId: 'host-current',
          sessions: [
            {
              id: 'host-other-session',
              name: 'Host session',
              cwd,
              updatedAt: '2026-09-26T10:00:00.000Z',
              messageCount: 4,
              preview: 'kept by the daemon',
            },
          ],
          unreadableSessionIds: [],
        },
      });
      expect(view.lastFrame()).toContain('Host session');
      expect(view.lastFrame()).toContain('Select a session to resume');

      link.sent.length = 0;
      await press(view.stdin, '\r');
      expect(link.sent).toContainEqual({
        type: 'switch-session',
        sessionId: 'host-other-session',
        requestId: expect.any(String),
      });
      // The App keeps its channel; the host's `session_switched` is what moves it.
      expect(createChannel).toHaveBeenCalledTimes(1);
      // A refusal is shown where the terminal shows what happened, and the switch is over.
      const request = link.sent.find((message) => message.type === 'switch-session');
      await link.push({
        type: 'session_change_failed',
        code: 'limit',
        message: 'Four sessions are live; none can be closed.',
        ...(request?.type === 'switch-session' && request.requestId !== undefined
          ? { requestId: request.requestId }
          : {}),
      });
      expect(view.lastFrame()).toContain('Four sessions are live; none can be closed.');
    } finally {
      view.unmount();
      await channel.stop();
    }
  });

  async function resumeAgainst(
    answer: (requestId: string) => TServerMessage,
    notice: string,
  ): Promise<string> {
    const link = scriptedConnection();
    const channel = new WireTuiChannel({ connection: link, driverId: 'attach:1' });
    const view = await renderApp(
      <App
        cwd={cwd}
        createChannel={() => channel}
        requestSessionSwitch={(sessionId) => channel.requestSessionSwitch(sessionId)}
        cliAdapter={cliAdapter(join(cwd, 'settings.json'))}
      />,
    );
    try {
      expect(view.lastFrame()).toContain('Type a message');
      link.sent.length = 0;
      await link.push({
        type: 'ui_intent',
        event: { intent: { type: 'show-session-picker' }, requesterDriverId: 'attach:1' },
      });
      await link.push(answer(lastListRequestId(link.sent)));
      expect(view.lastFrame()).toContain(notice);
      return view.lastFrame();
    } finally {
      view.unmount();
      await channel.stop();
    }
  }

  it('gives the prompt back with the reason when the host cannot list its sessions', async () => {
    const frame = await resumeAgainst(
      (requestId) => ({
        type: 'sessions_error',
        requestId,
        code: 'not_available',
        message: 'Session listing is not available on this host.',
      }),
      'Session listing is not available on this host.',
    );
    expect(frame).not.toContain('Select a session to resume');
    expect(frame).not.toContain('Waiting for response');
    expect(frame).toContain('Type a message');
  });

  it("prints the new session's transcript when the switch and its history arrive together", async () => {
    const link = scriptedConnection();
    const channel = new WireTuiChannel({ connection: link, driverId: 'attach:1' });
    const view = await renderApp(
      <App
        cwd={cwd}
        createChannel={() => channel}
        requestSessionSwitch={(sessionId) => channel.requestSessionSwitch(sessionId)}
        cliAdapter={cliAdapter(join(cwd, 'settings.json'))}
      />,
    );
    const entry = (id: string, content: string) => ({
      id,
      timestamp: '2026-09-26T10:00:00.000Z',
      category: 'chat',
      type: 'user',
      data: { id: `m-${id}`, role: 'user', content, state: 'complete' },
    });
    try {
      expect(link.sent).toContainEqual(expect.objectContaining({ type: 'get-history' }));
      await link.push({
        type: 'history',
        startIndex: 0,
        total: 3,
        entries: [entry('o1', 'old one'), entry('o2', 'old two'), entry('o3', 'old three')],
      });
      expect(view.lastFrame()).toContain('old three');
      // One chunk from the host: the switch and the new session's history, handled in one pass.
      await link.push(
        { type: 'session_switched', event: { sessionId: 'session-2' } },
        {
          type: 'history',
          startIndex: 0,
          total: 1,
          entries: [entry('n1', 'new session prompt')],
        },
      );
      expect(view.lastFrame()).toContain('new session prompt');
      expect(view.lastFrame()).toContain('Switched to session session-2.');
    } finally {
      view.unmount();
      await channel.stop();
    }
  });

  it('detaches on Ctrl-] the way it does on Ctrl-C and /exit', async () => {
    const link = scriptedConnection();
    const channel = new WireTuiChannel({ connection: link, driverId: 'attach:1' });
    const view = await renderApp(
      <App
        cwd={cwd}
        createChannel={() => channel}
        requestSessionSwitch={(sessionId) => channel.requestSessionSwitch(sessionId)}
        cliAdapter={cliAdapter(join(cwd, 'settings.json'))}
      />,
    );
    try {
      expect(view.lastFrame()).toContain('Type a message');
      await press(view.stdin, '\x1d');
      expect(channel.getSnapshot().isShuttingDown).toBe(true);
      expect(JSON.stringify(channel.getSnapshot().history)).toContain(
        'Detached. The session keeps running.',
      );
      expect(link.sent.some((message) => message.type === 'submit')).toBe(false);
    } finally {
      view.unmount();
      await channel.stop();
    }
  });

  it('opens no empty picker when the host has no sessions to resume', async () => {
    const frame = await resumeAgainst(
      (requestId) => ({
        type: 'sessions',
        requestId,
        listing: { currentSessionId: 'host-current', sessions: [], unreadableSessionIds: [] },
      }),
      'No saved sessions to resume',
    );
    expect(frame).not.toContain('Select a session to resume');
    expect(frame).not.toContain('Waiting for response');
    expect(frame).toContain('Type a message');
  });

  describe('when the host leaves sealed sessions out of its listing', () => {
    const HOST_SESSION = {
      id: 'host-other-session',
      name: 'Host session',
      cwd: '/work',
      updatedAt: '2026-09-26T10:00:00.000Z',
      messageCount: 4,
      preview: 'kept by the daemon',
    };

    function listing(
      sessions: readonly (typeof HOST_SESSION)[],
      lockedSessionCount?: number,
    ): (requestId: string) => TServerMessage {
      return (requestId) => ({
        type: 'sessions',
        requestId,
        listing: {
          currentSessionId: 'host-current',
          sessions: [...sessions],
          unreadableSessionIds: [],
          ...(lockedSessionCount === undefined ? {} : { lockedSessionCount }),
        },
      });
    }

    // The host counts sealed sessions it cannot open whether its keys are locked or it has none, and
    // which it is does not cross the wire, so nothing here can say an unlock would open them.
    it("says the host's sealed sessions are not listed when its picker would read as empty", async () => {
      const frame = await resumeAgainst(listing([], 3), '3 saved sessions are sealed and not');
      // The notice wraps at the terminal's width.
      expect(frame.replace(/\s+/g, ' ')).toContain(
        'No saved sessions to resume in this workspace. 3 saved sessions are sealed and not listed here.',
      );
      expect(frame).not.toMatch(/unlock/i);
      expect(frame).not.toContain('Select a session to resume');
    });

    it('says it beside the sessions the host did list, in the singular for one', async () => {
      const frame = await resumeAgainst(
        listing([HOST_SESSION], 1),
        '1 saved session is sealed and not listed here.',
      );
      expect(frame).not.toMatch(/unlock/i);
      expect(frame).toContain('Select a session to resume');
      expect(frame).toContain('Host session');
    });

    it('says nothing about sealed sessions when the host counts none or sends no count', async () => {
      const none = await resumeAgainst(listing([], 0), 'No saved sessions to resume');
      const absent = await resumeAgainst(listing([], undefined), 'No saved sessions to resume');
      for (const frame of [none, absent]) expect(frame).not.toContain('sealed');
    });
  });
});
