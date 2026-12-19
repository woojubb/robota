// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../App.js';

import type { IPersonalApi } from '../../shell/client.js';
import type { ISpaceView } from '../../../src/spaces/contract.js';

const useWsSession = vi.hoisted(() => vi.fn());
vi.mock('@robota-sdk/agent-ui-web/client', () => ({
  ProductIdentityProvider: ({ children }: { children: React.ReactNode }) => children,
  SessionSurface: () => null,
  useWsSession,
}));

const space: ISpaceView = {
  id: 'space-one',
  name: 'Travel plans',
  instructions: '',
  opening: 'Help plan the trip.',
  tag: 'travel',
  pinned: [],
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  useWsSession.mockReset();
  vi.unstubAllGlobals();
});

async function beginOpening(start = true) {
  let acknowledge!: (sessionId: string) => void;
  let reject!: (error: Error) => void;
  const selection = new Promise<string>((resolve, fail) => {
    acknowledge = resolve;
    reject = fail;
  });
  const chat = {
    status: 'connected',
    sessionReady: true,
    transcriptReady: true,
    connectionEpoch: 1,
    sessionStatus: { sessionId: 'current-chat' },
    boundSessionId: 'current-chat',
    messages: [{ role: 'user', content: 'Existing chat' }],
    selectSession: vi.fn(() => selection),
    send: vi.fn(),
    setSessionSidebarOpen: vi.fn(),
    retryConnection: vi.fn(),
    isBoundToSession: (sessionId: string) => chat.boundSessionId === sessionId,
  };
  useWsSession.mockReturnValue(chat);
  const api = {
    spaces: async () => [space],
    tabs: async () => [],
    sideChats: async () => [],
    listPages: async () => [],
    ideas: async () => [],
    notifications: async () => ({ messages: [], latest: 0 }),
    feed: async () => [],
  } as unknown as IPersonalApi;
  const show = () => <App wsUrl="wss://service.example.test/chat" hosted api={api} />;
  const { rerender } = render(show());
  fireEvent.click(await screen.findByRole('button', { name: /Travel plans/iu }));
  const startButton = await screen.findByRole('button', { name: 'New chat in this space' });
  if (start) {
    fireEvent.click(startButton);
    expect(chat.selectSession).toHaveBeenCalledOnce();
  }
  return {
    send: chat.send,
    acknowledge,
    reject,
    startButton,
    selectSession: chat.selectSession,
    update(change: Partial<typeof chat>) {
      Object.assign(chat, change);
      rerender(show());
    },
  };
}

describe('hosted Space chat openings', () => {
  it('keeps the Space open and disables new chat during a hosted outage', async () => {
    const app = await beginOpening(false);
    app.update({ status: 'disconnected', sessionReady: false });
    expect(app.startButton.hasAttribute('disabled')).toBe(true);
    fireEvent.click(app.startButton);
    expect(screen.getByRole('button', { name: 'New chat in this space' })).toBe(app.startButton);
    expect(app.selectSession).not.toHaveBeenCalled();
    expect(app.send).not.toHaveBeenCalled();
  });

  it('sends only after the selected destination is bound and ready', async () => {
    const app = await beginOpening();
    app.update({
      sessionReady: false,
      transcriptReady: false,
      boundSessionId: 'new-chat',
      messages: [],
    });
    await act(async () => app.acknowledge('new-chat'));
    expect(app.send).not.toHaveBeenCalled();
    app.update({ sessionReady: true, sessionStatus: { sessionId: 'new-chat' } });
    expect(app.send).not.toHaveBeenCalled();
    app.update({ transcriptReady: true });
    expect(app.send).toHaveBeenCalledExactlyOnceWith({
      type: 'submit',
      prompt: space.opening,
      sessionId: 'new-chat',
    });
  });

  it('does not mistake an unhydrated chat for an empty chat', async () => {
    const app = await beginOpening(false);
    app.update({ transcriptReady: false, messages: [] });
    expect(app.startButton.hasAttribute('disabled')).toBe(true);
    fireEvent.click(app.startButton);
    expect(app.send).not.toHaveBeenCalled();
    expect(app.selectSession).not.toHaveBeenCalled();

    app.update({
      transcriptReady: true,
      messages: [{ role: 'user', content: 'Earlier question in this chat' }],
    });
    fireEvent.click(app.startButton);
    expect(app.selectSession).toHaveBeenCalledOnce();
    expect(app.send).not.toHaveBeenCalled();
  });

  it.each(['refusal', 'epoch change', 'moved destination'])(
    'discards the prompt after %s',
    async (interruption) => {
      const app = await beginOpening();
      if (interruption === 'refusal') {
        await act(async () => app.reject(new Error('The host refused to create a chat.')));
      } else {
        app.update({ sessionReady: false, boundSessionId: 'new-chat' });
        await act(async () => app.acknowledge('new-chat'));
        if (interruption === 'epoch change') app.update({ connectionEpoch: 2 });
        else app.update({ boundSessionId: 'another-chat' });
      }

      app.update({
        sessionReady: true,
        boundSessionId: 'new-chat',
        sessionStatus: { sessionId: 'new-chat' },
        messages: [],
      });
      expect(app.send).not.toHaveBeenCalled();
    },
  );
});
