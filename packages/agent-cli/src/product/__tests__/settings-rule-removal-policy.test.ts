/**
 * Deleting a permission rule from the Settings screen is decided where the command that deletes one
 * is decided.
 *
 * A real session, the real `/permissions` command and a real settings file stand behind the wire
 * handler a web or desktop client talks to. A host that refuses `/permissions`, by its organization's
 * policy or by its remote-command policy, refuses the screen's deletion with the same message.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import {
  createSettingsPermissionRulesAdapter,
  InteractiveSession,
} from '@robota-sdk/agent-framework';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { createPermissionsCommandModule } from '@robota-sdk/agent-product/command';
import { createOutboundDelivery, createSessionMessageHandler } from '@robota-sdk/agent-transport';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createSurfaceInbox } from '../../__tests__/helpers/surface-inbox.js';
import { createSettingsReporter } from '../settings-reporter.js';

import type {
  ICommandHostAdapters,
  IOrgPolicy,
  IRemoteCommandPolicy,
  ISettingsDocumentStore,
  TSettingsData,
} from '@robota-sdk/agent-framework';

const testHost = createTestFrameworkHost();
const RULES = { allow: ['Read'], deny: ['Bash(rm -rf *)', 'Write(.env)'] };

/** A client's connection to a session whose user settings file declares {@link RULES}. */
async function connect(policy: {
  readonly orgPolicy?: IOrgPolicy;
  readonly remoteCommandPolicy?: IRemoteCommandPolicy;
}) {
  const directory = mkdtempSync(join(tmpdir(), 'test-product-rule-removal-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'settings.json');
  writeFileSync(path, JSON.stringify({ language: 'en', permissions: RULES }));
  const read = (): TSettingsData => JSON.parse(readFileSync(path, 'utf8')) as TSettingsData;
  const write = (settings: TSettingsData): void => writeFileSync(path, JSON.stringify(settings));

  const source = createNodeHostSettingsSource('user', path);
  const store: ISettingsDocumentStore = {
    kind: 'host',
    scope: 'user',
    displayName: path,
    source,
    read,
    write,
  };
  const commandHostAdapters: ICommandHostAdapters = {
    settings: { read, write },
    permissionRules: createSettingsPermissionRulesAdapter([source], [store]),
  };
  const session = new InteractiveSession({
    host: testHost,
    cwd: directory,
    provider: createScriptedProvider([]).provider,
    config: {
      defaultTrustLevel: 'moderate',
      provider: { name: 'scripted', model: 'scripted-model', apiKey: undefined },
      permissions: { ...RULES, ask: [] },
      env: {},
    },
    bare: true,
    commandModules: [createPermissionsCommandModule()],
    commandHostAdapters,
    ...policy,
  });
  onTestFinished(() => session.shutdown());
  await session.whenInitialized();
  const inbox = createSurfaceInbox();
  const { onMessage } = createSessionMessageHandler({
    session,
    deliver: createOutboundDelivery(inbox.deliver, vi.fn()),
    driverId: 'browser',
    settingsReporter: createSettingsReporter({
      commandHostAdapters,
      settingsSources: [source],
      settingsStores: [store],
    }),
  });
  const removeFromScreen = (kind: 'allow' | 'deny' | 'ask', pattern: string, scope = 'user'): void =>
    onMessage(
      JSON.stringify({
        type: 'update-settings',
        requestId: 'remove-1',
        patch: { field: 'removePermissionRule', scope, kind, pattern },
      }),
    );
  /** Whichever of the two the host answers with, so a wrong one fails instead of being waited past. */
  const answer = () => Promise.race([inbox.received('settings'), inbox.received('settings_error')]);
  return { answer, removeFromScreen, settings: read };
}

describe('deleting a permission rule from the Settings screen', () => {
  it("is refused when the organization's policy blocks /permissions, and the rule stays", async () => {
    const { answer, removeFromScreen, settings } = await connect({
      orgPolicy: { blockedCommands: ['permissions'], adminContact: 'ops@example.com' },
    });

    removeFromScreen('deny', 'Bash(rm -rf *)');
    const answered = await answer();

    expect(answered).toMatchObject({ type: 'settings_error', code: 'refused' });
    expect(answered).toHaveProperty(
      'message',
      expect.stringMatching(/^Command \/permissions is blocked by your organization policy\..*ops@/su),
    );
    expect(settings()).toEqual({ language: 'en', permissions: RULES });
  });

  it('is refused when the remote-command policy refuses /permissions, and the rule stays', async () => {
    const isAllowed = vi.fn((name: string) => name !== 'permissions');
    const { answer, removeFromScreen, settings } = await connect({
      remoteCommandPolicy: { isAllowed },
    });

    removeFromScreen('deny', 'Bash(rm -rf *)');
    const answered = await answer();

    expect(answered).toMatchObject({
      type: 'settings_error',
      code: 'refused',
      message: "command 'permissions' is not permitted by the configured remote-command policy",
    });
    // Asked as a command that changes something, not as one that only reads.
    expect(isAllowed).toHaveBeenCalledWith('permissions', false);
    expect(settings()).toEqual({ language: 'en', permissions: RULES });
  });

  it.each(['user ', ' user', 'user\tdeny'])(
    'rejects a scope that cannot be one command argument (%j) and keeps the file intact',
    async (scope) => {
      const { answer, removeFromScreen, settings } = await connect({});

      removeFromScreen('deny', 'Bash(rm -rf *)', scope);

      expect(await answer()).toMatchObject({ type: 'settings_error', code: 'invalid' });
      expect(settings()).toEqual({ language: 'en', permissions: RULES });
    },
  );

  it('deletes that rule and no other where nothing refuses it', async () => {
    const { answer, removeFromScreen, settings } = await connect({});

    removeFromScreen('deny', 'Bash(rm -rf *)');
    const answered = await answer();

    expect(settings()).toEqual({
      language: 'en',
      permissions: { allow: ['Read'], deny: ['Write(.env)'] },
    });
    if (answered.type !== 'settings') throw new Error(answered.message);
    expect(answered.settings.permissionRules.map((rule) => rule.pattern)).toEqual([
      'Read',
      'Write(.env)',
    ]);
  });
});
