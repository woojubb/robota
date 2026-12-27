// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { testProduct } from './product-fixture.js';
import type { IGuiHost } from '../gui-host.js';

const sockets: Socket[] = [];
class Socket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  onmessage?: (event: { data: string }) => void;
  sent: { type: string; requestId?: string }[] = [];
  constructor() { sockets.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose?.({ code: 1006 }); }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  open() {
    this.readyState = Socket.OPEN;
    this.onopen?.();
    this.receive({ type: 'surface_role', role: 'drive' });
  }
  status(sessionId: string) {
    this.receive({
      type: 'session_status',
      status: {
        sessionId, model: 'fixture', permissionMode: 'acceptEdits', effort: 'auto', goal: null,
        context: { usedPercentage: 0, usedTokens: 0, maxTokens: 100, remainingPercentage: 100 },
        capabilities: {
          modelRequests: true, requestOptions: true, replyStreaming: true, compaction: true,
          reconfiguration: true, parkedApprovals: true, continuation: 'history',
        },
      },
    });
  }
  list(currentSessionId: string) {
    this.receive({
      type: 'sessions',
      requestId: this.sent.filter((frame) => frame.type === 'list-sessions').at(-1)?.requestId,
      listing: {
        currentSessionId,
        unreadableSessionIds: [],
        sessions: ['original', 'primary'].map((id) => ({
          id, cwd: '/folder', live: true, updatedAt: '2025-01-01T00:00:00Z', messageCount: 0,
          name: id, preview: '',
        })),
      },
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sockets.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

async function openWorkspace(overrides: Partial<IGuiHost> = {}) {
  const host: IGuiHost = {
    kind: 'desktop',
    getEndpoint: async () => 'ws://127.0.0.1:1?token=fixture',
    signalReady: vi.fn(),
    onOpenSettings: () => () => {},
    onState: () => () => {},
    restartRuntime: vi.fn(),
    recoverRuntime: vi.fn(async () => 'retry' as const),
    ...overrides,
  };
  const view = render(<App host={host} product={testProduct} />);
  await act(async () => {});
  return { host, view };
}

const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const editor = () => screen.getByLabelText<HTMLTextAreaElement>('message');
const enter = () => fireEvent.keyDown(editor(), { key: 'Enter' });

it('keeps the draft in its confirmed chat after a restart and never replays the submitted turn', async () => {
  const recoverRuntime = vi.fn(async () => 'reloading' as const);
  const { view } = await openWorkspace({ recoverRuntime });
  const first = sockets[0]!;
  act(() => { first.open(); first.status('original'); });
  expect(editor().readOnly).toBe(true);
  act(() => first.list('original'));
  fireEvent.change(editor(), { target: { value: 'one request' } });
  enter();
  expect(first.sent.filter((frame) => frame.type === 'submit')).toEqual([
    { type: 'submit', prompt: 'one request', sessionId: 'original' },
  ]);
  fireEvent.change(editor(), { target: { value: 'unsent notes' } });
  act(() => first.close());
  expect(editor().value).toBe('unsent notes');
  expect(editor().readOnly).toBe(true);
  expect(screen.getByText('Opening chat…')).toBeTruthy();
  expect(screen.queryByText(/Connection lost|stopped|Reconnect/i)).toBeNull();
  enter();
  await advance(1000);
  expect(recoverRuntime).toHaveBeenCalledOnce();
  expect(first.sent.filter((frame) => frame.type === 'submit')).toHaveLength(1);
  view.unmount();

  await openWorkspace({ recoverRuntime });
  const next = sockets.at(-1)!;
  act(() => { next.open(); next.status('primary'); next.list('primary'); });
  expect(next.sent).toContainEqual(expect.objectContaining({ type: 'switch-session', sessionId: 'original' }));
  // The host temporarily puts this connection on its primary chat while the switch is in flight.
  expect(editor().readOnly).toBe(true);
  act(() => {
    next.receive({ type: 'session_switched', event: { sessionId: 'original' } });
    next.status('original');
    next.list('original');
  });
  expect(editor().value).toBe('unsent notes');
  expect(editor().readOnly).toBe(false);
  expect(next.sent.some((frame) => frame.type === 'submit')).toBe(false);
});

it('allows one recovery at a time, backs off and cancels on a live connection or unmount', async () => {
  let release!: (result: 'retry') => void;
  const pending = new Promise<'retry'>((resolve) => { release = resolve; });
  const recoverRuntime = vi.fn(async () => 'retry' as const).mockReturnValueOnce(pending);
  const { view } = await openWorkspace({ recoverRuntime });
  act(() => sockets[0]!.close());
  await advance(5000);
  expect(recoverRuntime).toHaveBeenCalledOnce();
  release('retry');
  await advance(1999);
  expect(recoverRuntime).toHaveBeenCalledOnce();
  await advance(1);
  expect(recoverRuntime).toHaveBeenCalledTimes(2);
  const next = sockets.at(-1)!;
  act(() => { next.open(); next.status('original'); next.list('original'); });
  await advance(30000);
  expect(recoverRuntime).toHaveBeenCalledTimes(2);
  act(() => next.close());
  await advance(1000);
  expect(recoverRuntime).toHaveBeenCalledTimes(3);
  view.unmount();
  await advance(30000);
  expect(recoverRuntime).toHaveBeenCalledTimes(3);
});

it('recovers a transient first launch without a stopped screen and retains specific instructions', async () => {
  const recoverRuntime = vi.fn<NonNullable<IGuiHost['recoverRuntime']>>(async () => 'reloading').mockResolvedValueOnce('retry');
  let fail = (): void => {};
  const { host } = await openWorkspace({
    getEndpoint: async () => null,
    onState: (listener) => {
      fail = () => listener('fatal', 'Check your folder permissions.');
      return () => {};
    },
    recoverRuntime,
  });
  act(() => fail());
  expect(screen.getByText('Opening your workspace…')).toBeTruthy();
  await advance(1000);
  expect(screen.getByText('Check your folder permissions.')).toBeTruthy();
  expect(screen.queryByText(/stopped|Reconnect|Try again/)).toBeNull();
  await advance(60000);
  expect(recoverRuntime).toHaveBeenCalledTimes(2);
  expect(host.restartRuntime).not.toHaveBeenCalled();
});

it('leaves protected failures for the owner and never forces a restart', async () => {
  const recoverRuntime = vi.fn(async () => 'unavailable' as const);
  let fail = (): void => {};
  const { host } = await openWorkspace({
    getEndpoint: async () => null,
    onState: (listener) => {
      fail = () => listener('fatal', 'The folder requires approval.');
      return () => {};
    },
    recoverRuntime,
  });
  act(() => fail());
  await advance(60000);
  expect(screen.getByRole('alert').textContent).toContain('The folder requires approval.');
  expect(recoverRuntime).toHaveBeenCalledOnce();
  expect(host.restartRuntime).not.toHaveBeenCalled();
});

it('keeps the original chat through repeated interruptions before the replacement binds', async () => {
  const recoverRuntime = vi.fn(async () => 'retry' as const)
    .mockRejectedValueOnce(new Error('temporary launch failure'));
  await openWorkspace({ recoverRuntime });
  const first = sockets[0]!;
  act(() => { first.open(); first.status('original'); first.list('original'); });
  fireEvent.change(editor(), { target: { value: 'still here' } });
  act(() => first.close());
  await advance(1000);
  const second = sockets.at(-1)!;
  act(() => { second.open(); second.status('primary'); second.list('primary'); });
  expect(editor().readOnly).toBe(true);
  act(() => second.close());
  await advance(1000);
  const third = sockets.at(-1)!;
  act(() => { third.open(); third.status('primary'); });
  act(() => third.close());
  await advance(1000);
  const fourth = sockets.at(-1)!;
  act(() => { fourth.open(); fourth.status('primary'); fourth.list('primary'); });
  expect(fourth.sent).toContainEqual(expect.objectContaining({ type: 'switch-session', sessionId: 'original' }));
  act(() => {
    fourth.receive({ type: 'session_switched', event: { sessionId: 'original' } });
    fourth.status('original');
  });
  expect(editor().value).toBe('still here');
  expect(sockets.flatMap((socket) => socket.sent).some((frame) => frame.type === 'submit')).toBe(false);
});

it('describes opening a local folder without asking the person to manage a process', async () => {
  await openWorkspace({ getEndpoint: async () => null });
  expect(screen.getByText('Opening your workspace…')).toBeTruthy();
  expect(screen.queryByText(/starting the agent|connect|stopped/iu)).toBeNull();
});

it('offers a folder action when a local page loses admission, without manual process controls', async () => {
  const { host } = await openWorkspace({ recoverRuntime: async () => 'unavailable' });
  const first = sockets[0]!;
  act(() => { first.open(); first.status('original'); first.list('original'); });
  act(() => first.close());
  await advance(1000);
  expect(screen.getByRole('alert').textContent).toContain('Open Folder');
  expect(screen.queryByText(/connect|stopped/iu)).toBeNull();
  expect(host.restartRuntime).not.toHaveBeenCalled();
});

it('shows a failed restart reason beside the draft until automatic recovery succeeds', async () => {
  const listeners = new Set<Parameters<IGuiHost['onState']>[0]>();
  const recoverRuntime = vi.fn(async () => {
    for (const listener of listeners) listener('starting', 'Allow access to this folder.');
    return 'retry' as const;
  });
  await openWorkspace({
    recoverRuntime,
    onState(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const first = sockets[0]!;
  act(() => { first.open(); first.status('original'); first.list('original'); });
  fireEvent.change(editor(), { target: { value: 'unsent notes' } });
  act(() => first.close());
  await advance(1000);
  expect(screen.getByText('Allow access to this folder.')).toBeTruthy();
  expect(editor().value).toBe('unsent notes');
  expect(editor().readOnly).toBe(true);
  const next = sockets.at(-1)!;
  act(() => { next.open(); next.status('original'); next.list('original'); });
  expect(screen.queryByText('Allow access to this folder.')).toBeNull();
  expect(editor().value).toBe('unsent notes');
  expect(editor().readOnly).toBe(false);
});

it('automatically restores the original chat after a failed session listing', async () => {
  const { host } = await openWorkspace();
  const first = sockets[0]!;
  act(() => { first.open(); first.status('original'); first.list('original'); });
  fireEvent.change(editor(), { target: { value: 'not for primary' } });
  act(() => first.close());
  await advance(1000);
  const second = sockets.at(-1)!;
  act(() => {
    second.open();
    second.status('primary');
    second.receive({
      type: 'sessions_error', code: 'list_failed', message: 'Temporarily unavailable.',
      requestId: second.sent.filter((frame) => frame.type === 'list-sessions').at(-1)?.requestId,
    });
  });
  enter();
  expect(editor().readOnly).toBe(true);
  await advance(1000);
  const third = sockets.at(-1)!;
  expect(third).not.toBe(second);
  act(() => { third.open(); third.status('primary'); third.list('primary'); });
  expect(third.sent).toContainEqual(expect.objectContaining({ type: 'switch-session', sessionId: 'original' }));
  expect(editor().readOnly).toBe(true);
  act(() => {
    third.receive({ type: 'session_switched', event: { sessionId: 'original' } });
    third.status('original');
  });
  expect(editor().value).toBe('not for primary');
  expect(editor().readOnly).toBe(false);
  expect(sockets.flatMap((socket) => socket.sent).some((frame) => frame.type === 'submit')).toBe(false);
  expect(host.recoverRuntime).toHaveBeenCalledOnce();
});
