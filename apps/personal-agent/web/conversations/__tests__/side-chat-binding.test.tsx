// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SideChat } from '../SideChat.js';

import type { IWsSessionState } from '@robota-sdk/agent-ui-web/client';

const hooks = vi.hoisted(() => ({ useWsSession: vi.fn() }));

vi.mock('@robota-sdk/agent-ui-web/client', () => ({
  useWsSession: hooks.useWsSession,
  SessionSurface: ({ state }: { state: Pick<IWsSessionState, 'messages' | 'send'> }) => (
    <>
      <div data-testid="side-transcript">{JSON.stringify(state.messages)}</div>
      <input aria-label="Side draft" />
      <button type="button" onClick={() => state.send({ type: 'submit', prompt: 'Follow up' })}>
        Send follow-up
      </button>
    </>
  ),
}));

afterEach(() => {
  cleanup();
  hooks.useWsSession.mockReset();
});

function pendingSessionId() {
  let resolve!: (sessionId: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((opened, failed) => {
    resolve = opened;
    reject = failed;
  });
  return { promise, resolve, reject };
}

function createPanel(resumeId?: string, hosted = false) {
  let binding: string | null = 'main-session';
  const currentBinding = (): string | null => binding;
  const starting = pendingSessionId();
  const selectSession = vi.fn(() => starting.promise);
  const send = vi.fn();
  const retryConnection = vi.fn();
  const onStarted = vi.fn(async () => 'Side question');
  const onBringBack = vi.fn();
  const onClose = vi.fn();
  const snapshot = {
    status: 'connected',
    boundSessionId: currentBinding(),
    connectionEpoch: 1,
    connectionLost: false,
    sessionReady: !hosted,
    selectSession,
    isBoundToSession: (sessionId: string) => binding === sessionId,
    sessionStatus: { sessionId: 'main-session' },
    messages: [{ id: 'primary-answer', role: 'assistant', content: 'Private main answer' }],
    activeTools: [],
    isThinking: false,
    sessionsError: null,
    setSessionSidebarOpen: vi.fn(),
    send,
    sendCommandSilently: vi.fn(),
    retryConnection,
  };
  hooks.useWsSession.mockImplementation(() => snapshot);
  const props = {
    wsUrl: 'ws://localhost/',
    hosted,
    mainSessionId: 'main-session',
    ...(resumeId !== undefined && { resumeId }),
    onStarted,
    onBringBack,
    onClose,
    onOpenModelSettings: vi.fn(),
  };
  const panel = render(<SideChat {...props} />);
  return {
    starting,
    selectSession,
    send,
    retryConnection,
    onStarted,
    onBringBack,
    onClose,
    update(options: Partial<typeof snapshot> = {}, canBringBack?: boolean) {
      Object.assign(snapshot, options);
      binding = snapshot.boundSessionId;
      panel.rerender(<SideChat {...props} {...(canBringBack !== undefined && { canBringBack })} />);
    },
  };
}

describe('the side chat session boundary', () => {
  it('keeps the hosted side draft and transcript while the independent session is restored', async () => {
    const panel = createPanel('saved-side', true);
    expect(hooks.useWsSession).toHaveBeenCalledWith('ws://localhost/', {
      restoreSession: false,
      hosted: true,
    });
    await act(async () => panel.starting.resolve('saved-side'));
    panel.update({
      boundSessionId: 'saved-side',
      sessionReady: true,
      sessionStatus: { sessionId: 'saved-side' },
      messages: [{ id: 'side-answer', role: 'assistant', content: 'Side answer' }],
    });
    fireEvent.change(screen.getByLabelText('Side draft'), {
      target: { value: 'Unsent side draft' },
    });
    panel.update({ status: 'disconnected', boundSessionId: null, sessionReady: false });
    expect(screen.getByDisplayValue('Unsent side draft')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(panel.send).not.toHaveBeenCalled();

    const reopened = pendingSessionId();
    panel.selectSession.mockReturnValueOnce(reopened.promise);
    panel.update({
      status: 'connected',
      connectionEpoch: 2,
      boundSessionId: 'main-session',
      sessionStatus: { sessionId: 'main-session' },
      messages: [{ id: 'main-answer', role: 'assistant', content: 'Other chat' }],
    });
    expect(panel.selectSession).toHaveBeenLastCalledWith('saved-side');
    expect(screen.getByTestId('side-transcript').textContent).toContain('Side answer');
    expect(screen.getByTestId('side-transcript').textContent).not.toContain('Other chat');
    await act(async () => reopened.resolve('saved-side'));
    panel.update({
      boundSessionId: 'saved-side',
      sessionReady: true,
      sessionStatus: { sessionId: 'saved-side' },
      messages: [{ id: 'side-answer', role: 'assistant', content: 'Side answer' }],
    });
    expect(screen.getByDisplayValue('Unsent side draft')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(panel.send).toHaveBeenCalledWith({
      type: 'submit',
      prompt: 'Follow up',
      sessionId: 'saved-side',
    });
  });

  it('does not select an existing side chat that the main panel is currently driving', () => {
    const panel = createPanel('main-session');
    expect(panel.selectSession).not.toHaveBeenCalled();
    expect(screen.getByText('This side chat is open in the main panel.')).toBeTruthy();
    expect(screen.queryByTestId('side-transcript')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    expect(panel.onBringBack).not.toHaveBeenCalled();
  });

  it('waits for a new binding before sending or recording the side question', async () => {
    const panel = createPanel();
    expect(hooks.useWsSession).toHaveBeenCalledWith('ws://localhost/', { restoreSession: false });
    expect(panel.selectSession).toHaveBeenCalledWith(undefined);
    expect(screen.queryByRole('form', { name: 'Start a side chat' })).toBeNull();
    expect(screen.queryByText(/Private main answer/iu)).toBeNull();

    await act(async () => panel.starting.resolve('new-side'));
    panel.update({ boundSessionId: 'new-side' });
    expect(screen.queryByRole('form', { name: 'Start a side chat' })).toBeNull();
    panel.update({ sessionStatus: { sessionId: 'new-side' }, messages: [] });
    fireEvent.change(screen.getByLabelText('Ask on the side'), {
      target: { value: 'Side question' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(panel.send).toHaveBeenCalledWith({
      type: 'submit',
      prompt: 'Side question',
      sessionId: 'new-side',
    });
    expect(panel.onStarted).toHaveBeenCalledWith('new-side', 'Side question');
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(panel.send).toHaveBeenLastCalledWith({
      type: 'submit',
      prompt: 'Follow up',
      sessionId: 'new-side',
    });

    panel.update({
      messages: [{ id: 'side-answer', role: 'assistant', content: 'Safe side answer' }],
    });
    await waitFor(() =>
      expect(screen.getByTestId('side-transcript').textContent).toContain('Safe side answer'),
    );
    panel.update({}, false);
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    expect(panel.onBringBack).not.toHaveBeenCalled();
    panel.update({}, true);
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    expect(panel.onBringBack).toHaveBeenCalledWith('Safe side answer');
  });

  it('keeps the primary transcript hidden through a failed resume and a reconnect', async () => {
    const panel = createPanel('saved-side');
    expect(panel.selectSession).toHaveBeenCalledWith('saved-side');
    expect(screen.queryByTestId('side-transcript')).toBeNull();
    await act(async () => panel.starting.reject(new Error('The saved chat could not be opened.')));
    expect(screen.queryByTestId('side-transcript')).toBeNull();
    expect(await screen.findByText('The saved chat could not be opened.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(panel.retryConnection).toHaveBeenCalledOnce();

    const reopened = pendingSessionId();
    panel.selectSession.mockReturnValueOnce(reopened.promise);
    panel.update({ connectionEpoch: 2 });
    expect(panel.selectSession).toHaveBeenLastCalledWith('saved-side');
    await act(async () => reopened.resolve('saved-side'));
    panel.update({
      boundSessionId: 'saved-side',
      sessionStatus: { sessionId: 'saved-side' },
      messages: [{ id: 'side-answer', role: 'assistant', content: 'Saved side answer' }],
    });
    expect(screen.getByTestId('side-transcript').textContent).toContain('Saved side answer');

    panel.update({ status: 'connecting', boundSessionId: null });
    expect(screen.queryByTestId('side-transcript')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(panel.onBringBack).not.toHaveBeenCalled();
    expect(panel.onClose).toHaveBeenCalledOnce();
  });
});
