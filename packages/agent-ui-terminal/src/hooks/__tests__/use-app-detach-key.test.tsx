/**
 * Ctrl-] detaches a terminal attached to a session a host runs, exactly like Ctrl-C and `/exit`
 * there. A terminal running its own session has nothing to detach from, so the key does nothing.
 */

import React from 'react';
import { Text } from 'ink';
import { cleanup } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mount, press } from '../../__tests__/helpers/ink-input.js';
import { useAppInputBindings } from '../useAppInputBindings.js';

type TOptions = Parameters<typeof useAppInputBindings>[0];

const CTRL_RIGHT_BRACKET = '\x1d';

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

describe('Ctrl-] detach', () => {
  it('leaves an attached terminal the way Ctrl-C does, driving or observing', async () => {
    for (const attached of [
      options({ attached: true }),
      options({ attached: true, readOnly: true }),
    ]) {
      const view = await mount(<Probe options={attached} />);
      await press(view.stdin, CTRL_RIGHT_BRACKET);
      expect(attached.shutdown).toHaveBeenCalledExactlyOnceWith('prompt_input_exit');
      view.unmount();
    }
  });

  it('does nothing on a terminal running its own session', async () => {
    const own = options();
    const view = await mount(<Probe options={own} />);
    await press(view.stdin, CTRL_RIGHT_BRACKET);
    expect(own.shutdown).not.toHaveBeenCalled();
  });
});
