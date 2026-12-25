import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecutionCapabilityError } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';

import { createSession } from '../create-session.js';
import { createModelPermissionClassifier } from '../model-permission-classifier.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import { NodeExecutionJournalStore } from '@robota-sdk/agent-session/node';

import type { IAIProvider, IManagedRunProvider } from '@robota-sdk/agent-core';
import type { ICreateSessionOptions, ICreateSessionOptionsBase } from '../create-session-types.js';
import type { TSessionProviderOptions } from '../session-provider-options.js';

vi.mock('../model-permission-classifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model-permission-classifier.js')>();
  return {
    ...actual,
    createModelPermissionClassifier: vi.fn(actual.createModelPermissionClassifier),
  };
});

const classifierFactory = vi.mocked(createModelPermissionClassifier);
const testHost = createTestFrameworkHost();

const directories: string[] = [];

beforeEach(() => classifierFactory.mockClear());
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const terminal: ICreateSessionOptions['terminal'] = {
  write: () => undefined,
  writeLine: () => undefined,
  writeMarkdown: () => undefined,
  writeError: () => undefined,
  prompt: async () => '',
  select: async () => 0,
  spinner: () => ({ stop: () => undefined, update: () => undefined }),
};

function modelStep(name: string): IAIProvider {
  return {
    name,
    version: 'test',
    chat: vi.fn(async () => ({
      id: 'reply',
      role: 'assistant',
      content: 'ok',
      timestamp: new Date(),
      state: 'complete',
    })),
    generateResponse: async () => ({ content: 'ok' }),
    supportsTools: () => false,
    validateConfig: () => true,
  } as never;
}

function managed(
  isolated: boolean,
  script: Parameters<typeof createScriptedManagedProvider>[0] = [{ reply: 'managed answer' }],
  stopWithinMs = 0,
) {
  const { provider, runs } = createScriptedManagedProvider(script, {
    name: 'managed',
    stopWithinMs,
    ...(isolated && { isolatesHelperRequests: true as const }),
  });
  return Object.assign(provider, { runs });
}

function journals(): NodeExecutionJournalStore {
  const directory = mkdtempSync(join(tmpdir(), 'create-session-'));
  directories.push(directory);
  return new NodeExecutionJournalStore(directory, { sealing: 'plain' });
}

/** A managed run composed the way the options' types require: its journal store, and optionally a helper. */
function managedRun(
  provider: IManagedRunProvider,
  helperProvider?: IAIProvider,
): TSessionProviderOptions {
  return {
    provider,
    execution: {
      journals: journals(),
      ...(helperProvider === undefined ? {} : { helperProvider }),
    },
  };
}

function options(
  seam: TSessionProviderOptions,
  extra: Partial<ICreateSessionOptionsBase> = {},
): ICreateSessionOptions {
  return {
    cwd: process.cwd(),
    host: testHost,
    config: {
      defaultTrustLevel: 'safe',
      provider: { name: 'test', model: 'test-model', apiKey: undefined },
      permissions: { allow: [], deny: [] },
      env: {},
    },
    context: { agentsMd: '', projectNotesMd: '' },
    terminal,
    defaultTools: [],
    assertJournalWriter: () => undefined,
    ...extra,
    ...seam,
  };
}

describe('createSession with a managed provider', () => {
  it('runs a turn under the default provider timeout', async () => {
    const provider = managed(false);
    const { session } = await createSession(options(managedRun(provider)));
    await expect(session.run('hi')).resolves.toBe('managed answer');
    expect(provider.runs).toHaveLength(1);
  });

  it('applies the configured provider timeout to the native run instead of refusing or dropping it', async () => {
    const stalled = managed(false, [() => new Promise<never>(() => {})], 20);
    const { session } = await createSession(
      options(managedRun(stalled), {
        config: {
          defaultTrustLevel: 'safe',
          provider: { name: 'test', model: 'test-model', apiKey: undefined, timeout: 40 },
          permissions: { allow: [], deny: [] },
          env: {},
        },
      }),
    );
    await expect(session.run('hi')).rejects.toThrow('idle timeout after 40ms');
  });

  it('refuses a cast that gives it no journal store, naming what it needs', async () => {
    await expect(
      createSession(options({ provider: managed(true) } as unknown as TSessionProviderOptions)),
    ).rejects.toThrow(/execution\.journals/);
  });

  it('refuses a journal store without the proof this process may write it', async () => {
    await expect(
      createSession(options(managedRun(managed(true)), { assertJournalWriter: undefined })),
    ).rejects.toThrow(/assertJournalWriter/);
  });

  it('refuses a managed helper provider by the capability it lacks', async () => {
    await expect(
      createSession(options(managedRun(managed(true), managed(true) as never))),
    ).rejects.toMatchObject({ capability: 'modelRequests', use: 'the helper provider' });
  });

  it('refuses subagents, which run model requests', async () => {
    await expect(
      createSession(options(managedRun(managed(true)), { enableAgentRuntime: true })),
    ).rejects.toBeInstanceOf(ExecutionCapabilityError);
  });

  it('builds the classifier only from the helper when the provider declares isolation', async () => {
    const provider = managed(true);
    const helper = modelStep('helper');
    const { session } = await createSession(options(managedRun(provider, helper)));
    expect(classifierFactory).toHaveBeenCalledOnce();
    expect(() => session.setPermissionMode('auto')).not.toThrow();
    // A verdict request goes to the helper, never to the managed provider.
    await session.checkToolPermission('Bash', { command: 'npm install' });
    expect(helper.chat).toHaveBeenCalledTimes(1);
    expect(provider.runs).toHaveLength(0);
  });

  it('refuses auto without an isolated classifier and names what to configure', async () => {
    const notIsolated = await createSession(
      options(managedRun(managed(false), modelStep('helper'))),
    );
    expect(() => notIsolated.session.setPermissionMode('auto')).toThrow(/isolatesHelperRequests/);
    const noHelper = await createSession(options(managedRun(managed(true))));
    expect(() => noHelper.session.setPermissionMode('auto')).toThrow(/helperProvider/);
    expect(classifierFactory).not.toHaveBeenCalled();
  });

  it('never derives a helper from the environment or defaults', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test-not-real');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-real');
    try {
      const providerFactory = vi.fn();
      const { session } = await createSession(
        options(managedRun(managed(true)), { providerFactory }),
      );
      expect(classifierFactory).not.toHaveBeenCalled();
      expect(() => session.setPermissionMode('auto')).toThrow();
      await session.run('hi');
      expect(providerFactory).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('createSession with a model-step provider', () => {
  it('still builds the classifier from the session provider and allows auto', async () => {
    const provider = modelStep('main');
    const { session } = await createSession(options({ provider }));
    expect(classifierFactory).toHaveBeenCalledOnce();
    expect(() => session.setPermissionMode('auto')).not.toThrow();
    await session.checkToolPermission('Bash', { command: 'npm install' });
    expect(provider.chat).toHaveBeenCalledTimes(1);
  });

  it('refuses a cast that gives it a helper, naming whose helper that is', async () => {
    await expect(
      createSession(
        options({
          provider: modelStep('main'),
          execution: { helperProvider: modelStep('helper') },
        } as unknown as TSessionProviderOptions),
      ),
    ).rejects.toThrow(/helper provider is for a managed provider/);
  });
});
