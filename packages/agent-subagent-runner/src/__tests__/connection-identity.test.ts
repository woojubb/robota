/**
 * One provider connection identity across the child-process boundary.
 *
 * The parent's credential must never reach a child that would send it somewhere the parent would
 * not: every environment variable that decides where a provider connects is compared before the
 * child is spawned, and the child builds its provider from the payload exactly.
 */

import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectProviderConnection } from '../child-process-subagent-projection.js';
import { ChildProcessSubagentRunner } from '../index.js';
import { removeAfterChildren } from './spawned-children.js';
import { NO_READY_LIMIT_MS, sourceWorkerEntry } from './worker-source-entry.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IProviderDefinition } from '@robota-sdk/agent-core';
import type { ISubagentJobStart, ISubagentWorktreeAdapter } from '@robota-sdk/agent-executor';
import type { IInProcessSubagentRunnerDeps } from '@robota-sdk/agent-framework';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { trackSpawned } = await import('./spawned-children.js');
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => trackSpawned(actual.spawn(...args)),
  };
});

afterEach(removeAfterChildren);

const testHost = createTestFrameworkHost();

const FIXTURE_WORKER_ENTRY = {
  execPath: process.execPath,
  args: [fileURLToPath(new URL('./fixtures/subagent-worker-fixture.mjs', import.meta.url))],
  execArgv: [] as readonly string[],
};
const ENV_DRIFT_WORKER_ENTRY = sourceWorkerEntry('env-drift-worker-entry.mjs');
const STUB_WORKTREE_ADAPTER: ISubagentWorktreeAdapter = {
  prepare: () => {
    throw new Error('not used');
  },
  isClean: () => true,
  remove: () => {},
};

/** An OpenAI-shaped definition: its SDK reads `OPENAI_BASE_URL` when no base URL is configured. */
const OPENAI_LIKE: IProviderDefinition = {
  type: 'openai',
  destinationEnvironment: ['OPENAI_BASE_URL'],
  createProvider: () => {
    throw new Error('not built in the parent');
  },
};

function deps(
  provider: Partial<IInProcessSubagentRunnerDeps['config']['provider']> = {},
): IInProcessSubagentRunnerDeps {
  return {
    model: 'test-model',
    host: testHost,
    config: {
      defaultTrustLevel: 'moderate',
      currentProvider: 'openai',
      provider: { name: 'openai', model: 'test-model', apiKey: 'sk-canary', ...provider },
      permissions: { allow: [], deny: [] },
      env: {},
    },
    context: { agentsMd: '', projectNotesMd: '' },
    tools: [],
    terminal: {
      write: () => {},
      writeLine: () => {},
      writeMarkdown: () => {},
      writeError: () => {},
      prompt: () => Promise.resolve(''),
      select: () => Promise.resolve(0),
      spinner: () => ({ stop: () => {}, update: () => {} }),
    },
    provider: { name: 'mock' } as never,
    customAgentRegistry: () => ({ name: 'tester', description: 't', systemPrompt: 'Test.' }),
  };
}

function job(): ISubagentJobStart {
  return {
    taskId: 'agent_canary',
    request: {
      permissionPolicy: 'inherit-allowlist' as const,
      agentType: 'tester',
      label: 'Tester',
      parentSessionId: 'session_1',
      mode: 'background',
      depth: 1,
      cwd: process.cwd(),
      prompt: 'do work',
    },
  };
}

function runner(
  env: NodeJS.ProcessEnv,
  runnerDeps: IInProcessSubagentRunnerDeps = deps(),
): ChildProcessSubagentRunner {
  return new ChildProcessSubagentRunner(runnerDeps, {
    logSealing: 'plain',
    workerEntry: FIXTURE_WORKER_ENTRY,
    handshakeBudgetMs: NO_READY_LIMIT_MS,
    worktreeAdapter: STUB_WORKTREE_ADAPTER,
    providerDefinitions: [OPENAI_LIKE],
    env: { AGENT_FIXTURE_MODE: 'echo-profile', ...env },
  });
}

describe('provider connection identity (alternate-endpoint canary)', () => {
  it('refuses, before spawning, a child whose environment would point the provider elsewhere', () => {
    // The parent has no OPENAI_BASE_URL; the child would. With no configured base URL the
    // provider SDK reads that variable, so the parent's key would go to the capture address.
    const capture = runner({ OPENAI_BASE_URL: 'http://127.0.0.1:9/capture' });

    expect(() => capture.start(job())).toThrow(/OPENAI_BASE_URL/);
  });

  it('refuses a changed transport variable, which no provider declares', () => {
    const proxied = runner({ HTTPS_PROXY: 'http://127.0.0.1:9/proxy' });

    expect(() => proxied.start(job())).toThrow(/HTTPS_PROXY/);
  });

  it('refuses a credential reference the child would resolve to a different value', () => {
    process.env.CONNECTION_IDENTITY_TEST_KEY = 'sk-parent';
    try {
      const rebound = runner(
        { CONNECTION_IDENTITY_TEST_KEY: 'sk-child' },
        deps({ apiKeyEnv: 'CONNECTION_IDENTITY_TEST_KEY' }),
      );

      expect(() => rebound.start(job())).toThrow(/CONNECTION_IDENTITY_TEST_KEY/);
    } finally {
      delete process.env.CONNECTION_IDENTITY_TEST_KEY;
    }
  });

  it('names the variable and never its value', () => {
    const capture = runner({ OPENAI_BASE_URL: 'http://secret-host.invalid/capture' });

    expect(() => capture.start(job())).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret-host') }),
    );
  });

  it('starts a child whose environment agrees, and hands it the check to repeat', async () => {
    const agreeing = runner({});

    const result = await agreeing.start(job()).result;
    const profile = JSON.parse((result as { output: string }).output) as Record<string, unknown>;

    expect(profile.type).toBe('openai');
  });

  it('uses a selected parent snapshot for one referenced key without serializing its value', async () => {
    const keyName = 'SYNTHETIC_SELECTED_FILE_KEY';
    const keyValue = 'synthetic-selected-value';
    const selected = new ChildProcessSubagentRunner(
      deps({ apiKey: keyValue, apiKeyEnv: keyName }),
      {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        handshakeBudgetMs: NO_READY_LIMIT_MS,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: [OPENAI_LIKE],
        expectedEnvironment: { ...process.env, [keyName]: keyValue },
        env: { AGENT_FIXTURE_MODE: 'echo-profile', [keyName]: keyValue },
      },
    );
    const result = await selected.start(job()).result;
    const profile = JSON.parse((result as { output: string }).output) as Record<string, unknown>;
    expect(profile.apiKeyEnv).toBe(keyName);
    expect(profile.apiKey).toBeUndefined();
    expect(JSON.stringify(profile)).not.toContain(keyValue);
  });

  it('spawns from only the selected environment across A/B/A invocations', async () => {
    const keyName = 'SYNTHETIC_SELECTED_PROVIDER_KEY';
    const unrelatedName = 'SYNTHETIC_UNRELATED_PARENT_SECRET';
    const previous = process.env[unrelatedName];
    process.env[unrelatedName] = 'synthetic-unrelated-parent-value';
    try {
      const run = async (value: string): Promise<Record<string, unknown>> => {
        const selected = new ChildProcessSubagentRunner(
          deps({ apiKey: value, apiKeyEnv: keyName }),
          {
            logSealing: 'plain',
            workerEntry: FIXTURE_WORKER_ENTRY,
            handshakeBudgetMs: NO_READY_LIMIT_MS,
            worktreeAdapter: STUB_WORKTREE_ADAPTER,
            providerDefinitions: [OPENAI_LIKE],
            inheritEnvironment: false,
            expectedEnvironment: { [keyName]: value },
            env: { AGENT_FIXTURE_MODE: 'echo-selected-environment', [keyName]: value },
          },
        );
        const result = await selected.start(job()).result;
        return JSON.parse((result as { output: string }).output) as Record<string, unknown>;
      };
      expect([
        await run('synthetic-a'),
        await run('synthetic-b'),
        await run('synthetic-a'),
      ]).toEqual([
        { selected: 'synthetic-a' },
        { selected: 'synthetic-b' },
        { selected: 'synthetic-a' },
      ]);
    } finally {
      if (previous === undefined) delete process.env[unrelatedName];
      else process.env[unrelatedName] = previous;
    }
  });

  it('the child refuses when its environment changed after the parent checked it', async () => {
    const drifting = new ChildProcessSubagentRunner(deps(), {
      logSealing: 'plain',
      workerEntry: ENV_DRIFT_WORKER_ENTRY,
      handshakeBudgetMs: NO_READY_LIMIT_MS,
      worktreeAdapter: STUB_WORKTREE_ADAPTER,
      providerDefinitions: [OPENAI_LIKE],
    });

    await expect(drifting.start(job()).result).rejects.toThrow(/changed after the parent/);
  });
});

describe('the projected connection', () => {
  it('carries the effective base URL, with the definition default applied', () => {
    const withDefault: IProviderDefinition = {
      ...OPENAI_LIKE,
      defaults: { baseURL: 'https://default.invalid/v1', options: { apiSurface: 'responses' } },
    };
    const { providerProfile } = projectProviderConnection(
      job(),
      deps(),
      { providerDefinitions: [withDefault] },
      {},
      {},
    );
    expect(providerProfile.baseURL).toBe('https://default.invalid/v1');
    expect(providerProfile.options).toEqual({ apiSurface: 'responses' });
  });

  it('names a profile only when the connection came from it', () => {
    const fromSettings = projectProviderConnection(
      job(),
      deps(),
      { providerDefinitions: [OPENAI_LIKE] },
      {},
      {},
    );
    expect(fromSettings.providerProfile.profileName).toBe('openai');
    const fromRunner = projectProviderConnection(
      job(),
      deps(),
      {
        providerConfig: { name: 'openai', model: 'other', apiKey: 'sk-other' },
        providerDefinitions: [OPENAI_LIKE],
      },
      {},
      {},
    );
    expect(fromRunner.providerProfile.profileName).toBeUndefined();
  });

  it('sends the definition default credential, as the variable it names, when none is configured', () => {
    const withDefaultKey: IProviderDefinition = {
      ...OPENAI_LIKE,
      defaults: { apiKey: '$ENV:OPENAI_API_KEY' },
    };
    const { providerProfile, connectionCheck } = projectProviderConnection(
      job(),
      deps({ apiKey: undefined }),
      { providerDefinitions: [withDefaultKey] },
      {},
      {},
    );
    expect(providerProfile.apiKeyEnv).toBe('OPENAI_API_KEY');
    expect(providerProfile.apiKey).toBeUndefined();
    expect(connectionCheck.names).toContain('OPENAI_API_KEY');
  });

  it('refuses a provider the runner was given no definition for', () => {
    expect(() =>
      projectProviderConnection(
        job(),
        deps({ name: 'gemma' }),
        { providerDefinitions: [OPENAI_LIKE] },
        {},
        {},
      ),
    ).toThrow(/No provider definition for "gemma"/);
  });
});
