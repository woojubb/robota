// packages/agent-cli/src/ui/__tests__/PluginTUI.test.tsx
import React from 'react';
import { render } from 'ink-testing-library';
import { describe, it, expect, vi } from 'vitest';
import PluginTUI from '../PluginTUI.js';
import { driveClock, mount, press } from './helpers/ink-input.js';
import type { ICommandPluginAdapter } from '@robota-sdk/agent-interface/command';

function mockCallbacks(): ICommandPluginAdapter {
  return {
    listInstalled: vi.fn().mockResolvedValue([]),
    listAvailablePlugins: vi.fn().mockResolvedValue([]),
    install: vi.fn().mockResolvedValue(undefined),
    uninstall: vi.fn().mockResolvedValue(undefined),
    enable: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn().mockResolvedValue(undefined),
    marketplaceAdd: vi.fn().mockResolvedValue('test-marketplace'),
    marketplaceRemove: vi.fn().mockResolvedValue(undefined),
    marketplaceUpdate: vi.fn().mockResolvedValue(undefined),
    marketplaceList: vi.fn().mockResolvedValue([]),
    reloadPlugins: vi.fn().mockResolvedValue({ loadedPluginCount: 0 }),
  };
}

describe('PluginTUI', () => {
  it('renders main menu with Marketplace and Installed Plugins', () => {
    const { lastFrame } = render(<PluginTUI callbacks={mockCallbacks()} onClose={() => {}} />);
    const frame = lastFrame()!;
    expect(frame).toContain('Marketplace');
    expect(frame).toContain('Installed Plugins');
  });

  it('calls onClose when Escape on main menu', async () => {
    driveClock();
    let closed = false;
    const { stdin } = await mount(
      <PluginTUI
        callbacks={mockCallbacks()}
        onClose={() => {
          closed = true;
        }}
      />,
    );
    await press(stdin, '\x1B');
    expect(closed).toBe(true);
  });

  it('navigates to installed plugins and shows actions', async () => {
    const cbs = mockCallbacks();
    cbs.listInstalled = vi
      .fn()
      .mockResolvedValue([{ name: 'my-plugin', description: 'A plugin', enabled: true }]);
    const { stdin, lastFrame } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    await press(stdin, '\x1B[B'); // Down to "Installed Plugins"
    await press(stdin, '\r');
    expect(lastFrame()!).toContain('my-plugin');
  });

  it('refreshes installed plugins only after a confirmed uninstall succeeds', async () => {
    const cbs = mockCallbacks();
    cbs.listInstalled = vi.fn().mockResolvedValue([{ name: 'my-plugin', enabled: true }]);
    const { stdin, lastFrame } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    await press(stdin, '\x1B[B');
    await press(stdin, '\r');
    await press(stdin, '\r');
    expect(lastFrame()!).toContain('Uninstall plugin "my-plugin"?');
    await press(stdin, '\x1B[C');
    await press(stdin, '\r');
    expect(cbs.uninstall).not.toHaveBeenCalled();
    expect(cbs.listInstalled).toHaveBeenCalledOnce();
    await press(stdin, '\r');
    await press(stdin, '\r');
    expect(cbs.uninstall).toHaveBeenCalledExactlyOnceWith('my-plugin');
    expect(cbs.listInstalled).toHaveBeenCalledTimes(2);
  });

  it('navigates to marketplace list on Enter', async () => {
    const cbs = mockCallbacks();
    cbs.marketplaceList = vi.fn().mockResolvedValue([{ name: 'test-mp', type: 'github' }]);
    const { stdin, lastFrame } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    await press(stdin, '\r'); // Enter on "Marketplace"
    const frame = lastFrame()!;
    expect(frame).toContain('Add Marketplace');
  });

  // Regression: arrow keys must work after navigating to a sub-screen (resolvedRef reset via key)
  it('arrow keys work in marketplace list after navigating from main', async () => {
    const cbs = mockCallbacks();
    cbs.marketplaceList = vi.fn().mockResolvedValue([
      { name: 'mp-a', type: 'github' },
      { name: 'mp-b', type: 'git' },
    ]);
    const { stdin, lastFrame } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    await press(stdin, '\r'); // Enter on "Marketplace"
    // Should be on marketplace-list with arrow keys working
    await press(stdin, '\x1B[B'); // Down from "Add Marketplace" to "mp-a"
    await press(stdin, '\x1B[B'); // Down to "mp-b"
    const frame = lastFrame()!;
    // "mp-b" should be highlighted (has > prefix)
    expect(frame).toContain('mp-b');
    // Select mp-b → should navigate to marketplace-action
    await press(stdin, '\r');
    expect(lastFrame()!).toContain('Browse plugins');
  });

  // Regression: installed plugin browse shows uninstall for already-installed plugins
  it('selecting installed plugin in browse shows uninstall action', async () => {
    const cbs = mockCallbacks();
    cbs.marketplaceList = vi.fn().mockResolvedValue([{ name: 'test-mp', type: 'github' }]);
    cbs.listAvailablePlugins = vi.fn().mockResolvedValue([
      { name: 'my-plugin', description: 'A plugin', installed: true },
      { name: 'new-plugin', description: 'Not installed', installed: false },
    ]);
    const { stdin, lastFrame } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    // Main → Marketplace
    await press(stdin, '\r');
    // Marketplace list → select test-mp
    await press(stdin, '\x1B[B'); // Down to "test-mp"
    await press(stdin, '\r');
    // Marketplace action → Browse plugins
    await press(stdin, '\r');
    // Browse → select installed "my-plugin"
    await press(stdin, '\r');
    // Should show uninstall action, not install scope
    expect(lastFrame()!).toContain('Uninstall');
    expect(lastFrame()!).not.toContain('User scope');
  });

  // Regression: uninstalled plugin in browse shows install scope selection
  it('selecting uninstalled plugin in browse shows install scope', async () => {
    const cbs = mockCallbacks();
    cbs.marketplaceList = vi.fn().mockResolvedValue([{ name: 'test-mp', type: 'github' }]);
    cbs.listAvailablePlugins = vi
      .fn()
      .mockResolvedValue([{ name: 'new-plugin', description: 'Not installed', installed: false }]);
    const { stdin, lastFrame } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    // Main → Marketplace
    await press(stdin, '\r');
    // Marketplace list → select test-mp
    await press(stdin, '\x1B[B');
    await press(stdin, '\r');
    // Marketplace action → Browse plugins
    await press(stdin, '\r');
    // Browse → select "new-plugin"
    await press(stdin, '\r');
    // Should show install scope, not uninstall
    expect(lastFrame()!).toContain('User scope');
    expect(lastFrame()!).toContain('Project scope');
  });

  // Regression: install passes name@marketplace format to callback
  it('install callback receives pluginId in name@marketplace format', async () => {
    const cbs = mockCallbacks();
    cbs.marketplaceList = vi.fn().mockResolvedValue([{ name: 'test-mp', type: 'github' }]);
    cbs.listAvailablePlugins = vi
      .fn()
      .mockResolvedValue([{ name: 'new-plugin', description: 'A plugin', installed: false }]);
    const { stdin } = await mount(<PluginTUI callbacks={cbs} onClose={() => {}} />);
    // Main → Marketplace → test-mp → Browse → new-plugin → User scope
    await press(stdin, '\r');
    await press(stdin, '\x1B[B');
    await press(stdin, '\r');
    await press(stdin, '\r'); // Browse plugins
    await press(stdin, '\r'); // new-plugin
    await press(stdin, '\r'); // User scope
    expect(cbs.install).toHaveBeenCalledWith('new-plugin@test-mp', 'user');
  });
});
