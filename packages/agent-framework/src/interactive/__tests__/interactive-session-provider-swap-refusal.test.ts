/**
 * A provider swap the Session refuses leaves the conversation and its provider as they were, and
 * the provider that was built for the swap is closed rather than left running.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Session } from '@robota-sdk/agent-session';
import {
  createScriptedManagedProvider,
  createScriptedProvider,
} from '@robota-sdk/agent-core/testing';

import { createNodeHostSettingsSource } from '../../config/node-host-settings-source.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';

import type { IManagedRunProvider, IProviderDefinition } from '@robota-sdk/agent-core';

const testHost = createTestFrameworkHost();

const terminal = {
  write: () => undefined,
  writeLine: () => undefined,
  writeMarkdown: () => undefined,
  writeError: () => undefined,
  prompt: async () => '',
  select: async () => 0,
  spinner: () => ({ stop: () => undefined, update: () => undefined }),
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-swap-refusal-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('InteractiveSession provider switch', () => {
  it('refuses a cross-kind swap by the capability and closes the provider it built', async () => {
    const closed = vi.fn(async () => undefined);
    const built = createScriptedManagedProvider([], { name: 'managed' }).provider;
    Object.assign(built, { close: closed });
    const definitions: IProviderDefinition<IManagedRunProvider>[] = [
      { type: 'managed', executionKind: 'managed-run', createProvider: () => built },
    ];
    const path = join(dir, 'settings.json');
    writeFileSync(
      path,
      JSON.stringify({
        currentProvider: 'chat',
        providers: { managed: { type: 'managed', model: 'managed-model' } },
      }),
    );
    const step = createScriptedProvider([{ text: 'ok' }]);
    const session = new Session({
      cwd: '/tmp',
      provider: step.provider,
      model: 'test-model',
      tools: [],
      systemMessage: 'system',
      hookTypeExecutors: [],
      terminal,
    });
    const interactive = new InteractiveSession({
      host: testHost,
      session,
      cwd: '/tmp',
      provider: step.provider,
      providerDefinitions: definitions,
      userSettingsSources: [createNodeHostSettingsSource('user', path)],
    } as never);
    const switchProvider = (profile: string): Promise<void> =>
      (interactive as unknown as { switchProvider(p: string): Promise<void> }).switchProvider(
        profile,
      );

    await expect(switchProvider('managed')).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'reconfiguration',
    });
    expect(closed).toHaveBeenCalledOnce();
    expect(session.getExecutionProvider()).toBe(step.provider);
    await session.shutdown();
  });
});
