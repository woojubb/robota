import React from 'react';
import { Text } from 'ink';
import { cleanup, render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { driveClock, mount, press, settle } from '../../__tests__/helpers/ink-input.js';
import { useAppInputBindings } from '../useAppInputBindings.js';

type TOptions = Parameters<typeof useAppInputBindings>[0];

function Probe({ options }: { options: TOptions }): React.ReactElement {
  useAppInputBindings(options);
  return <Text>ready</Text>;
}

function options(overrides: Partial<TOptions> = {}): TOptions {
  return {
    isThinking: false,
    isShuttingDown: false,
    readOnly: false,
    attached: false,
    permissionRequest: null,
    pendingUserAction: null,
    pluginVisible: false,
    transportVisible: false,
    sessionPickerVisible: false,
    workspaceSwitcherVisible: false,
    historySearchOpen: false,
    themePickerVisible: false,
    selectedEntry: undefined,
    backgroundListFocused: false,
    mainThreadEntryId: undefined,
    activeTools: [],
    abort: vi.fn(),
    stopWaitingLoop: vi.fn().mockResolvedValue(undefined),
    toggleWorkspaceSwitcher: vi.fn(),
    selectWorkspaceEntry: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
    recoveryError: undefined,
    recoveryPending: false,
    coordinationBlocked: false,
    retryRecovery: vi.fn(),
    ...overrides,
  };
}

afterEach(cleanup);

describe('Esc for a waiting self-paced loop', () => {
  it('returns from a followed job without aborting an active parent turn', async () => {
    const selectedEntry = {
      id: 'task:fork',
      sourceId: 'fork',
      kind: 'background_task' as const,
      taskKind: 'agent' as const,
      origin: { kind: 'slash_command' as const, sessionId: 'parent' },
      status: 'running' as const,
      state: 'working' as const,
      title: 'fork',
      unread: false,
      attention: 'none' as const,
      visibility: 'default' as const,
      updatedAt: '2026-11-05',
      controls: ['select' as const, 'send' as const],
      resumeSessionId: 'fork-session',
    };
    const state = options({ isThinking: true, selectedEntry, mainThreadEntryId: 'main' });
    const view = render(<Probe options={state} />);
    view.stdin.write('\u001b');
    await vi.waitFor(() => expect(state.selectWorkspaceEntry).toHaveBeenCalledWith('main'));
    expect(state.abort).not.toHaveBeenCalled();
    view.unmount();
  });

  it('keeps abort behavior for an ordinary background task while the parent is thinking', async () => {
    const selectedEntry = {
      id: 'task:plain',
      sourceId: 'plain',
      kind: 'background_task' as const,
      taskKind: 'agent' as const,
      origin: { kind: 'slash_command' as const, sessionId: 'parent' },
      status: 'running' as const,
      state: 'working' as const,
      title: 'plain',
      unread: false,
      attention: 'none' as const,
      visibility: 'default' as const,
      updatedAt: '2026-11-05',
      controls: ['select' as const, 'send' as const],
    };
    const state = options({ isThinking: true, selectedEntry, mainThreadEntryId: 'main' });
    const view = render(<Probe options={state} />);
    view.stdin.write('\u001b');
    await vi.waitFor(() => expect(state.abort).toHaveBeenCalledOnce());
    expect(state.selectWorkspaceEntry).not.toHaveBeenCalled();
    view.unmount();
  });
  it('routes idle Esc to targeted loop stop, but active-turn Esc to abort', async () => {
    const idle = options();
    const idleView = render(<Probe options={idle} />);
    idleView.stdin.write('\u001b');
    await vi.waitFor(() => expect(idle.stopWaitingLoop).toHaveBeenCalledOnce());
    expect(idle.abort).not.toHaveBeenCalled();
    idleView.unmount();

    const thinking = options({ isThinking: true });
    const thinkingView = render(<Probe options={thinking} />);
    thinkingView.stdin.write('\u001b');
    await vi.waitFor(() => expect(thinking.abort).toHaveBeenCalledOnce());
    expect(thinking.stopWaitingLoop).not.toHaveBeenCalled();
  });

  it('keeps list-focus and overlay Esc with their owning surfaces', async () => {
    driveClock();
    for (const blocked of [
      options({ backgroundListFocused: true }),
      options({ historySearchOpen: true }),
    ]) {
      const view = await mount(<Probe options={blocked} />);
      await press(view.stdin, '\u001b');
      expect(blocked.stopWaitingLoop).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it('leaves Esc to an open permission prompt, and aborts the turn once that is answered', async () => {
    driveClock();
    const permissionRequest = { toolName: 'Bash', toolArgs: {}, resolve: vi.fn() };
    const state = options({ isThinking: true });
    const view = await mount(<Probe options={{ ...state, permissionRequest }} />);
    await press(view.stdin, '\u001b');
    expect(state.abort).not.toHaveBeenCalled();

    await settle(() => view.rerender(<Probe options={state} />));
    await press(view.stdin, '\u001b');
    expect(state.abort).toHaveBeenCalledOnce();
  });

  it('stops nothing on an observing terminal: neither the turn nor the loop', async () => {
    driveClock();
    for (const observing of [
      options({ readOnly: true }),
      options({ readOnly: true, isThinking: true }),
    ]) {
      const view = await mount(<Probe options={observing} />);
      await press(view.stdin, '\u001b');
      expect(observing.stopWaitingLoop).not.toHaveBeenCalled();
      expect(observing.abort).not.toHaveBeenCalled();
      view.unmount();
    }
  });
});
