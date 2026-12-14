/**
 * What the product hands a session besides its provider when the provider runs its own loop: the
 * durable journal in the user's session directory, and the provider profile the user named for side
 * requests. Both stay explicit, and neither is built where it could write or send something the run
 * promised not to.
 */
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InteractiveSession, sessionProviderOptions } from '@robota-sdk/agent-framework';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { createRunScope } from '../run-scope.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import {
  commandModulesForProvider,
  closeRunProvider,
  composeManagedRun,
  HELPER_PROVIDER_SETTING_KEY,
  startupEffortFor,
} from '../managed-run-composition.js';

import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider, managedToolFrame } from '@robota-sdk/agent-core/testing';
import type {
  IAIProvider,
  IManagedRunProvider,
  IProviderDefinitionConfig,
} from '@robota-sdk/agent-core';
import type { ICommandModule } from '@robota-sdk/agent-framework';
import type { IManagedRunCompositionInput } from '../managed-run-composition.js';

let home: string;
let settingsPath: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-managed-run-')));
  settingsPath = join(home, 'settings.json');
  writeFileSync(
    settingsPath,
    JSON.stringify({
      currentProvider: 'main',
      providers: {
        main: { type: 'vendor-a', model: 'main-model', apiKey: 'k' },
        helper: { type: 'vendor-b', model: 'helper-model', apiKey: 'k' },
      },
    }),
  );
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const providerDefinitions = ['vendor-a', 'vendor-b'].map((type) => ({
  type,
  createProvider: (config: IProviderDefinitionConfig) =>
    ({ name: config.name, model: config.model }) as unknown as IAIProvider,
}));

const modelStep = { name: 'main', chat: vi.fn() } as unknown as IAIProvider;

function managedProvider(): IManagedRunProvider {
  return createScriptedManagedProvider(
    [{ execute: managedToolFrame('frame-1', [['call-1']], 'Act') }, { reply: 'managed answer' }],
    { name: 'managed-fixture' },
  ).provider;
}

const actTool = new FunctionTool(
  { name: 'Act', description: 'Fixture', parameters: { type: 'object', properties: {} } },
  async () => 'effect',
);

function input(overrides: Partial<IManagedRunCompositionInput> = {}): IManagedRunCompositionInput {
  return {
    productRuntime: createTestProductRuntime('test-product', { HOME: home }),
    provider: managedProvider(),
    noSessionPersistence: false,
    userSettings: {},
    safeMode: false,
    orgPolicy: null,
    settingsSources: [createNodeHostSettingsSource('user', settingsPath)],
    providerDefinitions,
    scope: createRunScope(),
    ...overrides,
  };
}

describe('the journal a session records managed turns in', () => {
  it('is the product store in the user session directory, and records a managed turn there', async () => {
    const options = input();
    const { providerOptions } = await composeManagedRun(options);
    const executionJournals = providerOptions.execution?.journals;
    expect(executionJournals).toBeDefined();

    const sessions = options.productRuntime.layout.userPaths.sessions;
    const session = new InteractiveSession({
      host: createTestFrameworkHost(),
      cwd: home,
      ...providerOptions,
      model: 'managed-model',
      bare: true,
      defaultTools: [],
      additionalTools: [actTool],
      permissionMode: 'bypassPermissions',
    });
    const failures: Error[] = [];
    session.on('error', (error: Error) => failures.push(error));
    try {
      await session.submit('go');
      expect(failures.map((failure) => failure.message)).toEqual([]);
      const id = (session as unknown as { getSessionOrThrow(): { getSessionId(): string } })
        .getSessionOrThrow()
        .getSessionId();
      const names = readdirSync(join(sessions, 'journals', id));
      expect(names.filter((name) => name.endsWith('.jsonl'))).toHaveLength(1);
      expect(names.filter((name) => name.endsWith('.sealed'))).toHaveLength(1);
      expect(await executionJournals?.forSession(id).unresolved()).toEqual([]);
    } finally {
      await session.shutdown();
    }
  });

  it('is handed to a model-step session too, which never writes into it', async () => {
    const options = input({ provider: modelStep });
    const { providerOptions } = await composeManagedRun(options);

    expect(providerOptions.execution?.journals).toBeDefined();
    expect(existsSync(join(options.productRuntime.layout.userPaths.sessions, 'journals'))).toBe(
      false,
    );
  });

  it('marks the provider borrowed on every composition, so no session closes the run shared one', async () => {
    expect((await composeManagedRun(input())).providerOptions.execution?.providerOwnership).toBe(
      'borrowed',
    );
    const unpersisted = input({ provider: modelStep, noSessionPersistence: true });
    expect(
      (await composeManagedRun(unpersisted)).providerOptions.execution?.providerOwnership,
    ).toBe('borrowed');
  });

  it('is the same provider and execution value every surface takes, never copied field by field', async () => {
    const { providerOptions } = await composeManagedRun(input());
    expect(sessionProviderOptions(providerOptions).execution).toBe(providerOptions.execution);
  });

  it('is absent from a model-step run that persists no session', async () => {
    const result = await composeManagedRun(
      input({ provider: modelStep, noSessionPersistence: true }),
    );
    expect(result.providerOptions.execution?.journals).toBeUndefined();
  });

  it('refuses a managed provider in a run that keeps no journal, rather than writing its turns in plain text', async () => {
    await expect(composeManagedRun(input({ noSessionPersistence: true }))).rejects.toThrow(
      /runs whole turns itself and records them in a durable journal/,
    );
  });

  it('is never built beside sealed conversations, which the journal has no format for', async () => {
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    overrideProductSecureMode(runtime, true);
    // No key holder is bound, so the product's own sealing decision refuses instead of going plain.
    await expect(composeManagedRun(input({ productRuntime: runtime }))).rejects.toThrow(
      /key holder is unavailable/,
    );
    expect(existsSync(join(runtime.layout.userPaths.sessions, 'journals'))).toBe(false);
  });
});

describe('the helper provider setting', () => {
  const named = { [HELPER_PROVIDER_SETTING_KEY]: 'helper' };

  it('names the provider profile a managed session sends its side requests to', async () => {
    const { providerOptions } = await composeManagedRun(input({ userSettings: named }));
    expect(providerOptions.execution?.helperProvider).toMatchObject({ model: 'helper-model' });
  });

  it('is closed with the run scope, and only the helper that was built', async () => {
    const closed: string[] = [];
    const definitionsWithClose = ['vendor-a', 'vendor-b'].map((type) => ({
      type,
      createProvider: (config: IProviderDefinitionConfig) =>
        ({
          name: config.name,
          close: async () => void closed.push(config.name),
        }) as unknown as IAIProvider,
    }));
    const scope = createRunScope();
    await composeManagedRun(
      input({ userSettings: named, providerDefinitions: definitionsWithClose, scope }),
    );
    expect(closed).toEqual([]);
    await scope.close();
    expect(closed).toEqual(['vendor-b']);

    const without = createRunScope();
    await composeManagedRun(input({ providerDefinitions: definitionsWithClose, scope: without }));
    await without.close();
    expect(closed).toEqual(['vendor-b']);
  });

  it('is never inferred: with no setting a managed session has no helper', async () => {
    expect(
      (await composeManagedRun(input())).providerOptions.execution?.helperProvider,
    ).toBeUndefined();
  });

  it('is not built for a model-step provider, which sends nothing aside', async () => {
    const result = await composeManagedRun(input({ provider: modelStep, userSettings: named }));
    expect(result.providerOptions.execution?.helperProvider).toBeUndefined();
  });

  it('is ignored in safe mode, which starts without saved customizations', async () => {
    const result = await composeManagedRun(input({ userSettings: named, safeMode: true }));
    expect(result.providerOptions.execution?.helperProvider).toBeUndefined();
  });

  it('follows the organization policy and says so instead of starting with it', async () => {
    const result = await composeManagedRun(
      input({ userSettings: named, orgPolicy: { allowedProviders: ['main'] } }),
    );
    expect(result.providerOptions.execution?.helperProvider).toBeUndefined();
    expect(result.notice).toMatch(/"helper" is not allowed by your organization policy/);
  });

  it('fails the start, naming the setting, when the profile builds a managed provider', async () => {
    const definitions = [
      ...providerDefinitions,
      {
        type: 'vendor-c',
        executionKind: 'managed-run' as const,
        createProvider: () => managedProvider(),
      },
    ];
    writeFileSync(
      settingsPath,
      JSON.stringify({
        currentProvider: 'main',
        providers: {
          main: { type: 'vendor-a', model: 'main-model', apiKey: 'k' },
          helper: { type: 'vendor-c', model: 'helper-model', apiKey: 'k' },
        },
      }),
    );
    await expect(
      composeManagedRun(input({ userSettings: named, providerDefinitions: definitions })),
    ).rejects.toThrow(
      /Setting "helperProvider" names "helper": the helper provider needs modelRequests, which provider managed-fixture does not offer/,
    );
  });

  it('fails the start, naming the setting, when the profile cannot be built', async () => {
    await expect(
      composeManagedRun(input({ userSettings: { [HELPER_PROVIDER_SETTING_KEY]: 'missing' } })),
    ).rejects.toThrow(/Setting "helperProvider" names "missing"/);
  });

  it('is resolved through the credential resolver the main provider uses', async () => {
    const resolveProviderCredential = vi.fn(async (settings: { apiKey?: string }) => ({
      ...settings,
      apiKey: 'resolved',
    }));
    await composeManagedRun(
      input({ userSettings: named, resolveProviderCredential: resolveProviderCredential as never }),
    );
    expect(resolveProviderCredential).toHaveBeenCalledOnce();
  });
});

describe('what a managed session offers besides its provider', () => {
  const command = (name: string) => ({
    name,
    description: name,
    execute: async () => ({ success: true, message: '' }),
  });
  const subagents: ICommandModule = {
    name: 'subagents',
    sessionRequirements: ['runtime'],
    systemCommands: [command('agent'), command('fork')],
  };
  const plain: ICommandModule = { name: 'plain', systemCommands: [] };

  it('leaves out the commands that start subagents, naming them', () => {
    const result = commandModulesForProvider(managedProvider(), [plain, subagents]);
    expect(result.modules).toEqual([plain]);
    expect(result.withheldCommands).toEqual(['/agent', '/fork']);
  });

  it('keeps every command for a model-step provider', () => {
    const modules = [plain, subagents];
    expect(commandModulesForProvider(modelStep, modules)).toEqual({
      modules,
      withheldCommands: [],
    });
  });

  it('starts a managed session with no effort setting when none was chosen', () => {
    expect(startupEffortFor(managedProvider(), 'auto')).toBeUndefined();
    expect(startupEffortFor(modelStep, 'auto')).toBe('auto');
  });

  it('keeps an effort someone chose, for the session to refuse rather than drop', () => {
    expect(startupEffortFor(managedProvider(), 'low')).toBe('low');
  });

  it('leaves no selection as none for either kind of provider', () => {
    expect(startupEffortFor(managedProvider(), undefined)).toBeUndefined();
    expect(startupEffortFor(modelStep, undefined)).toBeUndefined();
  });
});

describe('closing the provider a run built', () => {
  it('closes it, and reports rather than throws when it fails to close', async () => {
    const close = vi.fn(async () => {});
    await closeRunProvider({ name: 'p', close } as never);
    expect(close).toHaveBeenCalledOnce();

    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(
        closeRunProvider({
          name: 'p',
          close: async () => {
            throw new Error('stuck');
          },
        } as never),
      ).resolves.toBeUndefined();
      expect(String(write.mock.calls[0]?.[0])).toContain('stuck');
      await expect(closeRunProvider({ name: 'p' } as never)).resolves.toBeUndefined();
    } finally {
      write.mockRestore();
    }
  });
});
