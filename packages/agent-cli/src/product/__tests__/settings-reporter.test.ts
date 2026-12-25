/**
 * The Settings screen's server-side read/write. Every field but the removal of a permission rule
 * applies through `session.executeCommand` — the exact call a `/language`, `/mode`, `/output-style`,
 * `/preset`, `/sandbox`, `/provider` or `/model` command would make — so a refusal a command gives is
 * the refusal the Settings screen gives. `/language` runs without the restart it asks for.
 *
 * Every adapter but one is an in-memory fake, so nothing here touches `the configured user root` — there is nothing
 * to point HOME at. The one exception: the `providers` section is read through
 * `readMergedProviderSettings(settingsSources)`, the same merged, multi-layer read `/provider` itself
 * uses, and `TSettingsSource`'s "host" kind can only be backed by a real file (`agent-framework` gives its
 * "project" kind no fakeable constructor from outside) — those tests alone use an
 * isolated temp file, cleaned up with `onTestFinished`, never `the configured user root`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createSettingsReporter } from '../settings-reporter.js';

import type { ICreateSettingsReporterOptions } from '../settings-reporter.js';
import type {
  ICommandHostAdapters,
  ICommandSettingsAdapter,
  ISettingsDocumentStore,
  TProviderSettingsDocument,
  TSettingsData,
} from '@robota-sdk/agent-framework';
import type { IProviderDefinition } from '@robota-sdk/agent-core';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type { IProtocolSession } from '@robota-sdk/agent-transport';

/** An isolated temp-file-backed provider settings source, cleaned up when the test ends. */
function tempProviderSettingsSource(
  document: TProviderSettingsDocument,
): ICreateSettingsReporterOptions['settingsSources'][number] {
  const dir = mkdtempSync(join(tmpdir(), 'test-product-settings-reporter-test-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'settings.json');
  writeFileSync(path, JSON.stringify(document));
  return createNodeHostSettingsSource('user', path);
}

const ANTHROPIC: IProviderDefinition = {
  type: 'anthropic',
  displayName: 'Anthropic',
  credentialRequirement: { anyOf: ['apiKey'] },
  createProvider: () => {
    throw new Error('not used');
  },
};

function fakeSettingsAdapter(initial: TSettingsData = {}): ICommandSettingsAdapter {
  let data = initial;
  return {
    read: () => data,
    write: (next) => {
      data = next;
    },
  };
}

function fakeStore(
  scope: ISettingsDocumentStore['scope'],
  initial: TSettingsData,
): ISettingsDocumentStore {
  let data = initial;
  return {
    kind: scope === 'user' ? 'host' : 'project',
    scope,
    displayName: `${scope}.json`,
    source: { kind: 'host', scope: 'user' } as unknown as ISettingsDocumentStore['source'],
    read: () => data,
    write: (next) => {
      data = next;
    },
  };
}

function setup(options: {
  executeCommand?: IProtocolSession['executeCommand'];
  permissionMode?: string;
  commandHostAdapters?: Partial<ICommandHostAdapters>;
  settingsSources?: ICreateSettingsReporterOptions['settingsSources'];
  settingsStores?: ICreateSettingsReporterOptions['settingsStores'];
  providerDefinitions?: ICreateSettingsReporterOptions['providerDefinitions'];
  orgPolicy?: ICreateSettingsReporterOptions['orgPolicy'];
}): {
  session: IProtocolSession;
  reporter: ReturnType<typeof createSettingsReporter>;
  // The exact object `createSettingsReporter` closed over — same reference `applyPatch`'s
  // `language` case swaps `.process` on, so a test can read it back after a call.
  commandHostAdapters: ICommandHostAdapters;
} {
  const session = createTestInteractiveSession({
    ...(options.executeCommand ? { executeCommand: options.executeCommand } : {}),
    getStatusSnapshot: () => ({
      sessionId: 's',
      model: 'test-model',
      permissionMode: (options.permissionMode ?? 'default') as never,
      effort: 'auto',
      context: { usedTokens: 0, maxTokens: 1, usedPercentage: 0, remainingPercentage: 100 },
      goal: null,
      capabilities: {
        modelRequests: true,
        requestOptions: true,
        replyStreaming: true,
        compaction: true,
        reconfiguration: true,
        parkedApprovals: true,
        continuation: 'history',
      },
    }),
  });
  const commandHostAdapters: ICommandHostAdapters = {
    settings: fakeSettingsAdapter({ language: 'en' }),
    ...options.commandHostAdapters,
  };
  const reporter = createSettingsReporter({
    commandHostAdapters,
    settingsSources: options.settingsSources ?? [],
    settingsStores: options.settingsStores ?? [],
    ...(options.providerDefinitions ? { providerDefinitions: options.providerDefinitions } : {}),
    ...(options.orgPolicy ? { orgPolicy: options.orgPolicy } : {}),
  });
  return { session, reporter, commandHostAdapters };
}

function listResult(data: Record<string, unknown>): ICommandResult {
  return { success: true, message: '', data };
}

describe('createSettingsReporter', () => {
  it('builds a snapshot from the output-style/preset list commands and the status snapshot', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') {
        return listResult({
          outputStyles: [{ id: 'default', name: 'Default', description: 'Plain replies.' }],
          active: 'default',
        });
      }
      if (name === 'preset' && args === 'list') {
        return listResult({
          presets: [{ id: 'default', title: 'Default', description: 'Neutral baseline.' }],
          active: 'default',
        });
      }
      return null;
    });
    const { session, reporter } = setup({ executeCommand, permissionMode: 'acceptEdits' });

    const settings = await reporter.getSettings(session);

    expect(executeCommand).toHaveBeenCalledWith('output-style', 'list', 'remote');
    expect(executeCommand).toHaveBeenCalledWith('preset', 'list', 'remote');
    expect(settings.outputStyle).toEqual({
      current: 'default',
      choices: [{ id: 'default', label: 'Default', description: 'Plain replies.' }],
    });
    expect(settings.preset.current).toBe('default');
    expect(settings.preset.choices).toEqual([
      { id: 'default', label: 'Default', description: 'Neutral baseline.' },
    ]);
    expect(settings.language.current).toBe('en');
    expect(settings.permissionMode.current).toBe('acceptEdits');
    expect(settings.permissionMode.skipsAllChecksMode).toBe('bypassPermissions');
    // Plain labels, never the raw ids.
    expect(settings.permissionMode.choices).toContainEqual(
      expect.objectContaining({ id: 'default', label: 'Ask first' }),
    );
    expect(settings.permissionMode.choices).toContainEqual(
      expect.objectContaining({ id: 'bypassPermissions', label: 'Skip all checks' }),
    );
  });

  it('flags no built-in preset today — none of them resolve to bypassPermissions', async () => {
    // Documents the current catalog rather than asserting a specific id: `autonomous-builder`'s
    // `autonomy: 'act-first'` maps to `acceptEdits`, not `bypassPermissions` (see
    // `AUTONOMY_TO_PERMISSION_MODE` in `agent-product/preset`). The GUI shows no preset-confirmation dialog
    // today; a host-supplied preset that DOES set `permissionMode: 'bypassPermissions'` would be
    // flagged the same way, since the check reads the resolved option directly.
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') {
        return listResult({
          presets: [
            { id: 'default', title: 'Default', description: 'd' },
            { id: 'autonomous-builder', title: 'Autonomous Builder', description: 'd' },
            { id: 'careful-reviewer', title: 'Careful Reviewer', description: 'd' },
            { id: 'neutral-executor', title: 'Neutral Executor', description: 'd' },
          ],
          active: 'default',
        });
      }
      return null;
    });
    const { session, reporter } = setup({ executeCommand });
    const settings = await reporter.getSettings(session);
    expect(settings.preset.skipsAllChecksPresetIds).toEqual([]);
  });

  it('applies an output-style patch by calling the same command /output-style runs', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'concise') return { success: true, message: 'ok' };
      if (name === 'output-style' && args === 'list') {
        return listResult({ outputStyles: [], active: 'concise' });
      }
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    const outcome = await reporter.updateSettings(session, {
      field: 'outputStyle',
      styleId: 'concise',
    });

    expect(executeCommand).toHaveBeenCalledWith('output-style', 'concise', 'remote');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.settings.outputStyle.current).toBe('concise');
  });

  it('reports the command result message as the refusal when a patch fails, applying nothing', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'preset' && args === 'nope') {
        return { success: false, message: 'Unknown preset: nope. Available: default' };
      }
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    const outcome = await reporter.updateSettings(session, { field: 'preset', presetId: 'nope' });

    expect(outcome).toEqual({
      ok: false,
      code: 'invalid',
      message: 'Unknown preset: nope. Available: default',
    });
  });

  it('reports a guarded permission mode as refused, matching what /mode would refuse', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'mode' && args === 'bypassPermissions') {
        return { success: false, message: 'This workspace blocks bypassing every check.' };
      }
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    const outcome = await reporter.updateSettings(session, {
      field: 'permissionMode',
      mode: 'bypassPermissions',
    });

    expect(outcome).toEqual({
      ok: false,
      code: 'refused',
      message: 'This workspace blocks bypassing every check.',
    });
  });

  it('routes language through the same /language command path, so an optional remoteCommandPolicy sees it too', async () => {
    const settings = fakeSettingsAdapter({ language: 'en', outputStyle: 'default' });
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'language') {
        // Mirrors `/language`'s real host action closely enough for this test: it writes the same
        // settings document and requests a restart. The reporter must reach this exact path (proof
        // it isn't bypassed) while the restart it triggers must never fire (proof it's suppressed).
        settings.write({ ...settings.read(), language: args });
        commandHostAdapters.process?.requestRestart('other', 'Language change restart');
        return { success: true, message: `Language set to "${args}".` };
      }
      return null;
    });
    const requestRestart = vi.fn();
    const { session, reporter, commandHostAdapters } = setup({
      executeCommand,
      commandHostAdapters: { settings, process: { requestExit: vi.fn(), requestRestart } },
    });

    const outcome = await reporter.updateSettings(session, { field: 'language', language: 'ko' });

    expect(executeCommand).toHaveBeenCalledWith('language', 'ko', 'remote');
    expect(settings.read()).toEqual({ language: 'ko', outputStyle: 'default' });
    // The real adapter's `requestRestart` was swapped out for the duration of the call, so the
    // restart `/language`'s host action always requests never reached it.
    expect(requestRestart).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.settings.language.current).toBe('ko');
  });

  it('restores the real process adapter afterward, so a later genuine restart still works', async () => {
    const settings = fakeSettingsAdapter({ language: 'en' });
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'language') return { success: true, message: 'ok' };
      return null;
    });
    const requestRestart = vi.fn();
    const realProcess = { requestExit: vi.fn(), requestRestart };
    const { session, reporter, commandHostAdapters } = setup({
      executeCommand,
      commandHostAdapters: { settings, process: realProcess },
    });

    await reporter.updateSettings(session, { field: 'language', language: 'ko' });

    expect(commandHostAdapters.process).toBe(realProcess);
    commandHostAdapters.process?.requestRestart('other', 'unrelated restart');
    expect(requestRestart).toHaveBeenCalledExactlyOnceWith('other', 'unrelated restart');
  });

  it.each([
    ['the first', 'ko', 'ja'],
    ['the second', 'ja', 'ko'],
  ])('keeps the restart out of two changes at once, when %s ends first', async (_, first, last) => {
    // Two windows can each change the language while the session they share still initializes.
    const ends = new Map<string, () => void>();
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name !== 'language') return listResult({ outputStyles: [], presets: [] });
      await new Promise<void>((resolve) => ends.set(args, resolve));
      commandHostAdapters.process?.requestRestart('other', 'Language change restart');
      return { success: true, message: 'ok' };
    });
    const realProcess = { requestExit: vi.fn(), requestRestart: vi.fn() };
    const { session, reporter, commandHostAdapters } = setup({
      executeCommand,
      commandHostAdapters: { process: realProcess },
    });
    const changes = new Map(
      ['ko', 'ja'].map((language) => [
        language,
        reporter.updateSettings(session, { field: 'language', language }),
      ]),
    );

    for (const language of [first, last]) {
      ends.get(language)!();
      expect(await changes.get(language)).toMatchObject({ ok: true });
    }

    expect(realProcess.requestRestart).not.toHaveBeenCalled();
    expect(commandHostAdapters.process).toBe(realProcess);
  });

  it('reports the command result message as the refusal when /language fails, writing nothing', async () => {
    const settings = fakeSettingsAdapter({ language: 'en' });
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'language') {
        return {
          success: false,
          message: "command 'language' is not permitted by the configured remote-command policy",
        };
      }
      return null;
    });
    const { session, reporter } = setup({
      executeCommand,
      commandHostAdapters: { settings, process: { requestExit: vi.fn(), requestRestart: vi.fn() } },
    });

    const outcome = await reporter.updateSettings(session, { field: 'language', language: 'ko' });

    expect(outcome).toEqual({
      ok: false,
      code: 'invalid',
      message: "command 'language' is not permitted by the configured remote-command policy",
    });
    expect(settings.read()).toEqual({ language: 'en' });
  });

  it('changes no language before the host has a process adapter, by command or by itself', async () => {
    const executeCommand = vi.fn(async () => ({ success: true, message: 'ok' }));
    const settings = fakeSettingsAdapter({ language: 'en' });
    const { session, reporter } = setup({ executeCommand, commandHostAdapters: { settings } });

    const outcome = await reporter.updateSettings(session, { field: 'language', language: 'ko' });

    expect(outcome).toEqual({
      ok: false,
      code: 'not_available',
      message:
        'The language cannot be changed before this session has started. Try again in a moment.',
    });
    expect(settings.read()).toEqual({ language: 'en' });
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it('removes a permission rule through the adapter and leaves other rules and files untouched', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const userStore = fakeStore('user', {
      permissions: { allow: ['Bash(git push:*)'], deny: ['Bash(rm -rf *)'] },
    });
    const { session, reporter } = setup({
      executeCommand,
      commandHostAdapters: {
        permissionRules: {
          readLayers: () => [
            {
              source: 'user.json',
              scope: 'user',
              allow: ['Bash(git push:*)'],
              deny: ['Bash(rm -rf *)'],
              ask: [],
            },
          ],
          removeRule: (removal) => {
            const data = userStore.read() as {
              permissions: { allow: string[]; deny: string[]; ask: string[] };
            };
            const kind = removal.kind;
            const list = data.permissions[kind];
            if (!list.includes(removal.pattern)) return false;
            userStore.write({
              ...data,
              permissions: {
                ...data.permissions,
                [kind]: list.filter((p) => p !== removal.pattern),
              },
            });
            return true;
          },
        },
      },
      settingsStores: [userStore],
    });

    const outcome = await reporter.updateSettings(session, {
      field: 'removePermissionRule',
      scope: 'user',
      kind: 'allow',
      pattern: 'Bash(git push:*)',
    });

    expect(outcome.ok).toBe(true);
    expect(userStore.read()).toEqual({
      permissions: { allow: [], deny: ['Bash(rm -rf *)'] },
    });
  });

  it('answers not_available for a rule removal when the host cannot rewrite rules', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    const outcome = await reporter.updateSettings(session, {
      field: 'removePermissionRule',
      scope: 'user',
      kind: 'allow',
      pattern: 'Bash(git push:*)',
    });

    expect(outcome).toEqual({
      ok: false,
      code: 'not_available',
      message: 'Permission rules cannot be edited on this host.',
    });
  });

  it('maps the sandbox switch to auto-allow / off through the same /sandbox command', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'sandbox') return { success: true, message: 'ok' };
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    await reporter.updateSettings(session, { field: 'sandbox', enabled: true });
    expect(executeCommand).toHaveBeenCalledWith('sandbox', 'auto-allow', 'remote');

    await reporter.updateSettings(session, { field: 'sandbox', enabled: false });
    expect(executeCommand).toHaveBeenCalledWith('sandbox', 'off', 'remote');
  });

  it('builds the MCP and plugins sections from /mcp status and /plugin list', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'mcp' && args === 'status') {
        return listResult({
          servers: [
            {
              serverId: 'docs',
              displayName: 'docs',
              source: 'project',
              status: 'approved',
              allowed: true,
              connection: 'connected',
              toolNames: ['search_docs'],
            },
            {
              serverId: 'flaky',
              source: 'user',
              status: 'approved',
              allowed: true,
              connection: 'failed',
              connectionFailureReason: 'stdio connection failed',
              toolNames: [],
            },
          ],
        });
      }
      if (name === 'plugin' && args === 'list') {
        return listResult({
          plugins: [
            { name: 'formatter@test-product', description: 'Formats code.', enabled: true },
          ],
        });
      }
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    const settings = await reporter.getSettings(session);

    expect(settings.mcp.servers).toEqual([
      {
        id: 'docs',
        name: 'docs',
        scopeLabel: 'This project',
        status: 'connected',
        toolNames: ['search_docs'],
        enabled: true,
      },
      {
        id: 'flaky',
        name: 'flaky',
        scopeLabel: 'All projects',
        status: 'failed',
        statusReason: 'stdio connection failed',
        toolNames: [],
        enabled: true,
      },
    ]);
    expect(settings.plugins.plugins).toEqual([
      {
        id: 'formatter@test-product',
        name: 'formatter@test-product',
        description: 'Formats code.',
        enabled: true,
      },
    ]);
  });

  it('never calls an unattempted server "Not yet connected."', async () => {
    // A server whose transport `connect()`/`reload()` never even tries (sse/ws) reports no
    // `connection` and no `connectionFailureReason` at all — never "in progress".
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'mcp' && args === 'status') {
        return listResult({
          servers: [
            {
              serverId: 'events',
              source: 'user',
              status: 'approved',
              allowed: true,
              toolNames: [],
            },
          ],
        });
      }
      if (name === 'plugin' && args === 'list') return listResult({ plugins: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    const settings = await reporter.getSettings(session);

    expect(settings.mcp.servers).toEqual([
      {
        id: 'events',
        name: 'events',
        scopeLabel: 'All projects',
        status: 'failed',
        statusReason: 'Connection status is not available for this server.',
        toolNames: [],
        enabled: true,
      },
    ]);
    expect(settings.mcp.servers[0]?.statusReason).not.toContain('Not yet connected');
  });

  it('canInstall is true on a local read and false on a remote one', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    expect((await reporter.getSettings(session)).plugins.canInstall).toBe(true);
    expect((await reporter.getSettings(session, 'local')).plugins.canInstall).toBe(true);
    expect((await reporter.getSettings(session, 'remote')).plugins.canInstall).toBe(false);
  });

  it('mcpServerEnabled toggles through the same /mcp approve|reject command', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'mcp' && (args === 'approve docs' || args === 'reject docs')) {
        return { success: true, message: 'ok' };
      }
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    await reporter.updateSettings(session, {
      field: 'mcpServerEnabled',
      serverId: 'docs',
      enabled: true,
    });
    expect(executeCommand).toHaveBeenCalledWith('mcp', 'approve docs', 'remote');

    await reporter.updateSettings(session, {
      field: 'mcpServerEnabled',
      serverId: 'docs',
      enabled: false,
    });
    expect(executeCommand).toHaveBeenCalledWith('mcp', 'reject docs', 'remote');
  });

  it('reloadMcpServers and reloadPlugins call the same reload commands', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (name === 'mcp' && args === 'reload') return { success: true, message: 'ok' };
      if (name === 'reload-plugins') return { success: true, message: 'ok' };
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    await reporter.updateSettings(session, { field: 'reloadMcpServers' });
    expect(executeCommand).toHaveBeenCalledWith('mcp', 'reload', 'remote');

    await reporter.updateSettings(session, { field: 'reloadPlugins' });
    expect(executeCommand).toHaveBeenCalledWith('reload-plugins', '', 'remote');
  });

  it('pluginEnabled toggles through the same /plugin enable|disable command', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      if (
        name === 'plugin' &&
        (args === 'enable demo@test-product' || args === 'disable demo@test-product')
      ) {
        return { success: true, message: 'ok' };
      }
      return null;
    });
    const { session, reporter } = setup({ executeCommand });

    await reporter.updateSettings(session, {
      field: 'pluginEnabled',
      pluginId: 'demo@test-product',
      enabled: false,
    });
    expect(executeCommand).toHaveBeenCalledWith('plugin', 'disable demo@test-product', 'remote');
  });

  describe("installPlugin/uninstallPlugin forward this connection's locality to /plugin, the same rule the command uses", () => {
    it('a local install reaches the plugin command and succeeds', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        if (name === 'plugin' && args === 'install demo@test-product') {
          return { success: true, message: 'Installed plugin: demo@test-product' };
        }
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(
        session,
        { field: 'installPlugin', pluginId: 'demo@test-product' },
        'local',
      );

      expect(executeCommand).toHaveBeenCalledWith(
        'plugin',
        'install demo@test-product',
        'remote',
        undefined,
        'local',
      );
      expect(outcome.ok).toBe(true);
    });

    it("a remote install is refused, carrying the command's own plain message", async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        if (name === 'plugin' && args === 'install demo@test-product') {
          return {
            success: false,
            message:
              'Installing and uninstalling plugins runs code on this computer, so it only works ' +
              'from the desktop app or the page opened here — not from a remote device.',
          };
        }
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(
        session,
        { field: 'installPlugin', pluginId: 'demo@test-product' },
        'remote',
      );

      expect(executeCommand).toHaveBeenCalledWith(
        'plugin',
        'install demo@test-product',
        'remote',
        undefined,
        'remote',
      );
      expect(outcome).toEqual({
        ok: false,
        code: 'refused',
        message:
          'Installing and uninstalling plugins runs code on this computer, so it only works ' +
          'from the desktop app or the page opened here — not from a remote device.',
      });
    });

    it('a remote uninstall is refused the same way', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        if (name === 'plugin' && args === 'uninstall demo@test-product') {
          return { success: false, message: 'not from a remote device.' };
        }
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(
        session,
        { field: 'uninstallPlugin', pluginId: 'demo@test-product' },
        'remote',
      );

      expect(executeCommand).toHaveBeenCalledWith(
        'plugin',
        'uninstall demo@test-product',
        'remote',
        undefined,
        'remote',
      );
      expect(outcome.ok).toBe(false);
    });
  });

  it('describes "regular" mode accurately: confined but still prompting, not "without a prompt"', async () => {
    const executeCommand = vi.fn(async (name: string, args: string) => {
      if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
      if (name === 'preset' && args === 'list') return listResult({ presets: [] });
      return null;
    });
    const { session, reporter } = setup({
      executeCommand,
      commandHostAdapters: {
        sandbox: {
          status: () => ({ mode: 'regular', network: true, excludedCommands: [] }),
          setMode: vi.fn(),
        },
      },
    });

    const settings = await reporter.getSettings(session);

    // "regular" still confines commands (not `off`), so the switch reads as on, but it still asks
    // before each command — the opposite of what the switch's own "auto-allow" target mode does.
    expect(settings.sandbox.enabled).toBe(true);
    expect(settings.sandbox.description).not.toMatch(/without a prompt/);
    expect(settings.sandbox.description).toMatch(/prompts still appear/);
  });

  describe('Providers & Models section', () => {
    it('lists configured profiles, built from the same merged read /provider itself uses', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const settingsSources = [
        tempProviderSettingsSource({
          currentProvider: 'anthropic',
          providers: {
            anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-test' },
          },
        }),
      ];
      const { session, reporter } = setup({
        executeCommand,
        settingsSources,
        providerDefinitions: [ANTHROPIC],
      });

      const settings = await reporter.getSettings(session);

      expect(settings.providers.profiles).toEqual([
        {
          name: 'anthropic',
          providerLabel: 'Anthropic',
          model: { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6' },
          current: true,
        },
      ]);
    });

    it('never puts a key value in the snapshot — only a plain connection state', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const settingsSources = [
        tempProviderSettingsSource({
          currentProvider: 'anthropic',
          providers: { anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6' } }, // no apiKey
        }),
      ];
      const { session, reporter } = setup({
        executeCommand,
        settingsSources,
        providerDefinitions: [ANTHROPIC],
      });

      const settings = await reporter.getSettings(session);
      const serialized = JSON.stringify(settings);

      expect(settings.providers.profiles[0]!.connectionState).toBe('Key missing');
      expect(serialized).not.toMatch(/sk-|apiKey/i);
    });

    it('omits a profile an org policy allowlist excludes', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const settingsSources = [
        tempProviderSettingsSource({
          currentProvider: 'anthropic',
          providers: {
            anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-test' },
            backup: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-test-2' },
          },
        }),
      ];
      const { session, reporter } = setup({
        executeCommand,
        settingsSources,
        providerDefinitions: [ANTHROPIC],
        orgPolicy: { allowedProviders: ['anthropic'] },
      });

      const settings = await reporter.getSettings(session);

      expect(settings.providers.profiles.map((p) => p.name)).toEqual(['anthropic']);
    });

    it('"Use" switches through the same /provider switch path (validate, hot-swap, persist)', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'switch backup') {
          return {
            success: true,
            message: 'Switched to backup (claude-haiku-4-5). History preserved.',
          };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'providerProfile',
        profileName: 'backup',
      });

      expect(executeCommand).toHaveBeenCalledWith('provider', 'switch backup', 'remote');
      expect(outcome.ok).toBe(true);
    });

    it('reports a failed switch as a refusal, applying nothing', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'switch ghost') {
          return { success: false, message: 'Provider profile "ghost" was not found.' };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'providerProfile',
        profileName: 'ghost',
      });

      expect(outcome).toEqual({
        ok: false,
        code: 'refused',
        message: 'Provider profile "ghost" was not found.',
      });
    });

    it('"Model" switches to the named profile first, then through the same /model <id> path', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'switch backup') {
          return {
            success: true,
            message: 'Switched to backup (claude-haiku-4-5). History preserved.',
          };
        }
        if (name === 'model' && args === 'claude-haiku-4-5') {
          return { success: true, message: 'Model: Claude Haiku 4.5' };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'providerModel',
        profileName: 'backup',
        modelId: 'claude-haiku-4-5',
      });

      expect(executeCommand).toHaveBeenCalledWith('provider', 'switch backup', 'remote');
      expect(executeCommand).toHaveBeenCalledWith('model', 'claude-haiku-4-5', 'remote');
      expect(outcome.ok).toBe(true);
    });

    it('"Model" never runs /model when switching to the named profile is refused', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'switch ghost') {
          return { success: false, message: 'Provider profile "ghost" was not found.' };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'providerModel',
        profileName: 'ghost',
        modelId: 'claude-haiku-4-5',
      });

      expect(outcome).toEqual({
        ok: false,
        code: 'refused',
        message: 'Provider profile "ghost" was not found.',
      });
      expect(executeCommand).not.toHaveBeenCalledWith(
        'model',
        expect.anything(),
        expect.anything(),
      );
    });

    it('"Model" on the already-current profile is a no-op switch, then /model <id>', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'switch anthropic') {
          return { success: true, message: 'Already using provider "anthropic".' };
        }
        if (name === 'model' && args === 'claude-haiku-4-5') {
          return { success: true, message: 'Model: Claude Haiku 4.5' };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'providerModel',
        profileName: 'anthropic',
        modelId: 'claude-haiku-4-5',
      });

      expect(outcome.ok).toBe(true);
    });

    it('"Delete" goes through /provider delete <profile> --confirmed, refused when it is the profile in use', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'delete anthropic --confirmed') {
          return {
            success: false,
            message: 'Cannot delete the profile in use. Switch to another profile first.',
          };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'deleteProviderProfile',
        profileName: 'anthropic',
      });

      // `--confirmed`: this write already went through the GUI's own ConfirmDialog before reaching
      // here — a modal write has nowhere to render a follow-up ask, unlike a plainly-typed
      // `/provider delete <profile>`, which confirms interactively first (agent-product/command's own tests).
      expect(executeCommand).toHaveBeenCalledWith(
        'provider',
        'delete anthropic --confirmed',
        'remote',
      );
      expect(outcome).toEqual({
        ok: false,
        code: 'refused',
        message: 'Cannot delete the profile in use. Switch to another profile first.',
      });
    });

    it('"Delete" succeeds for an inactive profile, through the same command path', async () => {
      const executeCommand = vi.fn(async (name: string, args: string) => {
        if (name === 'provider' && args === 'delete backup --confirmed') {
          return { success: true, message: 'Provider profile deleted: backup.' };
        }
        if (name === 'output-style' && args === 'list') return listResult({ outputStyles: [] });
        if (name === 'preset' && args === 'list') return listResult({ presets: [] });
        return null;
      });
      const { session, reporter } = setup({ executeCommand });

      const outcome = await reporter.updateSettings(session, {
        field: 'deleteProviderProfile',
        profileName: 'backup',
      });

      expect(outcome.ok).toBe(true);
    });
  });
});
