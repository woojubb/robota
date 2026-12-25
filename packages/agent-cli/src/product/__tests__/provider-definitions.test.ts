import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createProviderFromConfig } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import { SESSION_JOURNALS_DIRECTORY } from '@robota-sdk/agent-session/node';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { enableSecureConversations } from '../../__tests__/helpers/secure-product-state.js';
import { registerLockedKeyHolder } from '../../startup/secure-runtime-composition.js';
import { parseCliArgs } from '../../utils/cli-args.js';
import { buildCommandSetup } from '../../startup/command-setup.js';
import { resolveCliRuntimeContext } from '../../startup/product-bootstrap.js';
import { readCliProviderSettings } from '../../startup/provider-startup.js';
import { createNativeRuntimeProviderDefinition } from '@robota-sdk/agent-provider-native-runtime';
import { nativeRuntimeProviderAdditions } from '../native-runtime-additions.js';
import type { IProductDefinitionInputs, IProviderAdditions } from '../provider-additions.js';
import type { TProductConnectionDirectory } from '../session-stores.js';
import {
  modelStepProviderDefinitions,
  productProviderDefinitions,
  startProviderDefinitions,
} from '../provider-definitions.js';
import { createProductSubagentComposition } from '../subagent-composition.js';

import type { IParsedCliArgs } from '../../utils/cli-args.js';
import type {
  IManagedRunProvider,
  IProviderDefinition,
  IProviderDefinitionConfig,
  TProviderDefinition,
} from '@robota-sdk/agent-core';

/** What each built-in definition's own `createProvider` was handed, recorded beneath the product wrap. */
const received = vi.hoisted(() => [] as IProviderDefinitionConfig[]);

vi.mock('@robota-sdk/agent-provider/builtin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-provider/builtin')>();
  return {
    ...actual,
    createDefaultProviderDefinitions: () =>
      actual.createDefaultProviderDefinitions().map((definition) => ({
        ...definition,
        createProvider: (config: IProviderDefinitionConfig) => {
          received.push(config);
          return definition.createProvider(config);
        },
      })),
  };
});

const ANTHROPIC: IProviderDefinitionConfig = {
  name: 'anthropic',
  model: 'claude-sonnet-4-6',
  apiKey: 'sk-ant-test',
};
const OPENAI: IProviderDefinitionConfig = { name: 'openai', model: 'gpt-5.1', apiKey: 'sk-test' };
const GEMINI: IProviderDefinitionConfig = {
  name: 'gemini',
  model: 'gemini-3-flash-preview',
  apiKey: 'gemini-test',
};
const DEEPSEEK: IProviderDefinitionConfig = {
  name: 'deepseek',
  model: 'deepseek-chat',
  apiKey: 'deepseek-test',
};

function definitionFor(
  definitions: readonly TProviderDefinition[],
  type: string,
): IProviderDefinition {
  const definition = modelStepProviderDefinitions(definitions).find(
    (candidate) => candidate.type === type,
  );
  if (definition === undefined) throw new Error(`no ${type} definition`);
  return definition;
}

function webSearchEnabled(
  definitions: readonly TProviderDefinition[],
  config: IProviderDefinitionConfig,
): boolean | undefined {
  return definitionFor(definitions, config.name).createProvider(config).getCapabilities?.()
    .nativeWebTools.webSearch.enabled;
}

describe('productProviderDefinitions native web search default', () => {
  beforeEach(() => {
    received.length = 0;
    // A developer's own gateway variable would change which profiles OpenAI declares search for.
    vi.stubEnv('OPENAI_BASE_URL', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('turns native web search on for an Anthropic profile without options', () => {
    expect(webSearchEnabled(productProviderDefinitions(), ANTHROPIC)).toBe(true);
    expect(received.at(-1)?.options).toEqual({ nativeWebTools: { webSearch: true } });
  });

  it('turns it on for an Anthropic profile whose options leave nativeWebTools out, keeping the rest', () => {
    const options = { somethingElse: 'kept' };

    expect(webSearchEnabled(productProviderDefinitions(), { ...ANTHROPIC, options })).toBe(true);
    expect(received.at(-1)?.options).toEqual({
      somethingElse: 'kept',
      nativeWebTools: { webSearch: true },
    });
    expect(options).toEqual({ somethingElse: 'kept' });
  });

  it('uses a profile that sets nativeWebTools as written', () => {
    const off = { ...ANTHROPIC, options: { nativeWebTools: { webSearch: false } } };
    const empty = { ...ANTHROPIC, options: { nativeWebTools: {} } };

    expect(webSearchEnabled(productProviderDefinitions(), off)).toBe(false);
    expect(received.at(-1)).toBe(off);
    expect(webSearchEnabled(productProviderDefinitions(), empty)).toBe(false);
    expect(received.at(-1)).toBe(empty);
  });

  it('turns it on for an OpenAI profile without options', () => {
    expect(webSearchEnabled(productProviderDefinitions(), OPENAI)).toBe(true);
    expect(received.at(-1)?.options).toEqual({ nativeWebTools: { webSearch: true } });
  });

  it('leaves a Gemini profile as written, so it searches only when it asks', () => {
    expect(webSearchEnabled(productProviderDefinitions(), GEMINI)).toBe(false);
    expect(received.at(-1)).toBe(GEMINI);

    const asking = { ...GEMINI, options: { nativeWebTools: { webSearch: true } } };
    expect(webSearchEnabled(productProviderDefinitions(), asking)).toBe(true);
    expect(received.at(-1)).toBe(asking);
  });

  it.each([
    ['a compatible endpoint', { ...OPENAI, baseURL: 'http://localhost:1234/v1' }],
    ['Chat Completions', { ...OPENAI, options: { apiSurface: 'chat-completions' } }],
  ])('builds an OpenAI profile on %s untouched', (_label, profile) => {
    // The OpenAI definition throws on `nativeWebTools.webSearch: true` here, so a default leaked to
    // such a profile would fail the build of the provider instead of reaching this line.
    expect(webSearchEnabled(productProviderDefinitions(), profile)).toBe(false);
    expect(received.at(-1)).toBe(profile);
  });

  it('leaves an OpenAI profile alone while OPENAI_BASE_URL redirects the SDK', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://gateway.example.com/v1');

    expect(webSearchEnabled(productProviderDefinitions(), OPENAI)).toBe(false);
    expect(received.at(-1)).toBe(OPENAI);
  });

  it('leaves a provider definition that declares nothing untouched', () => {
    expect(webSearchEnabled(productProviderDefinitions(), DEEPSEEK)).toBe(false);
    expect(received.at(-1)).toBe(DEEPSEEK);
  });
});

describe('productProviderDefinitions reaches the parent session and the child-process worker', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'product-provider-definitions-')));
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  beforeEach(() => {
    received.length = 0;
  });

  it('applies to the parent session when the caller supplies no provider definitions', () => {
    const setup = buildCommandSetup(
      cwd,
      { noUpdateCheck: true } as unknown as IParsedCliArgs,
      { productRuntime: createTestProductRuntime('test-product', { HOME: cwd }) },
      '0.0.0-test',
    );

    expect(setup.callerSuppliedProviderDefinitions).toBe(false);
    expect(setup.providerDefinitions.some(({ type }) => type === 'native-runtime')).toBe(false);
    expect(
      webSearchEnabled(modelStepProviderDefinitions(setup.providerDefinitions), ANTHROPIC),
    ).toBe(true);
  });

  it('exposes the native provider only to a conversation configured with a local install root', () => {
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: cwd,
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
    });
    const setup = buildCommandSetup(
      cwd,
      { noUpdateCheck: true } as unknown as IParsedCliArgs,
      { productRuntime, providerAdditions: nativeRuntimeProviderAdditions },
      '0.0.0-test',
    );
    expect(setup.callerSuppliedProviderDefinitions).toBe(false);
    const native = setup.providerDefinitions.find(({ type }) => type === 'native-runtime');
    expect(native).toMatchObject({
      connectionMethods: ['api-key'],
      setupSteps: [{ key: 'model' }],
    });
    // A worker sends model requests itself, so the registry it rebuilds leaves a managed type out.
    expect(
      createProductSubagentComposition(
        productRuntime,
        modelStepProviderDefinitions(
          startProviderDefinitions({ providerAdditions: nativeRuntimeProviderAdditions }, productRuntime),
        ),
      ).providerDefinitions.some(({ type }) => type === 'native-runtime'),
    ).toBe(false);

    const config = { name: 'native-runtime', model: 'fixture-model', apiKey: 'synthetic-key' };
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    try {
      expect(() => native?.createProvider(config)).toThrow('no supported process sandbox exists');
      platform.mockReturnValue('darwin');
      expect(() => native?.createProvider(config)).toThrow('configure a credential reference');
      expect(native?.createProvider({ ...config, apiKeyEnv: 'NATIVE_TEST_TOKEN' })).toMatchObject({
        kind: 'managed-run',
      });
      const versions = vi
        .spyOn(process, 'versions', 'get')
        .mockReturnValue({ ...process.versions, bun: 'fixture' });
      try {
        expect(() => native?.createProvider({ ...config, apiKeyEnv: 'NATIVE_TEST_TOKEN' })).toThrow(
          'use the Node CLI from npm',
        );
      } finally {
        versions.mockRestore();
      }
    } finally {
      platform.mockRestore();
    }
  });

  it('applies the product web-search default to an entry-built native definition without marking the set caller-supplied', () => {
    const entryAdditions: IProviderAdditions = {
      definitions: () => [
        createNativeRuntimeProviderDefinition({
          nativeRoot: undefined,
          maxLiveConnections: 4,
          hints: { missingRoot: 'pass the entry flag' },
        }),
      ],
    };
    const productRuntime = createTestProductRuntime('test-product', { HOME: cwd });
    const setup = buildCommandSetup(
      cwd,
      { noUpdateCheck: true } as unknown as IParsedCliArgs,
      { productRuntime, providerAdditions: entryAdditions },
      '0.0.0-test',
    );
    expect(setup.callerSuppliedProviderDefinitions).toBe(false);
    expect(webSearchEnabled(modelStepProviderDefinitions(setup.providerDefinitions), ANTHROPIC)).toBe(true);
    const native = setup.providerDefinitions.find(({ type }) => type === 'native-runtime');
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    try {
      expect(() =>
        native?.createProvider({ name: 'native-runtime', model: 'm', apiKeyEnv: 'NATIVE_TEST_TOKEN' }),
      ).toThrow('no native runtime install root is configured; pass the entry flag');
    } finally {
      platform.mockRestore();
    }
  });

  it('opts in to native restart only for persisted plain conversations', () => {
    const workspace = join(cwd, 'native-restart');
    mkdirSync(workspace);
    const plain = createTestProductRuntime('test-product', {
      HOME: workspace,
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
    });
    const argv = ['--disable-update-check', '-p', 'fixture prompt'];
    const settings = {
      name: 'native-runtime',
      model: 'fixture-model',
      apiKey: 'synthetic-key',
      apiKeyEnv: 'NATIVE_TEST_TOKEN',
    };
    const continuationOf = (definitions: readonly TProviderDefinition[]) => {
      const definition = definitions.find(({ type }) => type === settings.name);
      if (definition === undefined) throw new Error('no native runtime definition');
      // The one step that asks for macOS; the stores are opened by the platform the test runs on.
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
      try {
        const provider = definition.createProvider(settings);
        return 'continuation' in provider ? provider.continuation.mode : undefined;
      } finally {
        platform.mockRestore();
      }
    };
    const persistent = buildCommandSetup(
      workspace,
      parseCliArgs(argv),
      { productRuntime: plain, providerAdditions: nativeRuntimeProviderAdditions },
      'fixture',
    );
    expect(continuationOf(persistent.providerDefinitions)).toBe('restartable');
    const ephemeral = buildCommandSetup(
      workspace,
      parseCliArgs([...argv, '--no-session-persistence']),
      { productRuntime: plain, providerAdditions: nativeRuntimeProviderAdditions },
      'fixture',
    );
    expect(continuationOf(ephemeral.providerDefinitions)).toBe('live');
    expect(
      continuationOf(
        startProviderDefinitions({ providerAdditions: nativeRuntimeProviderAdditions }, plain),
      ),
    ).toBe('live');
  });

  // The product refuses secure conversations on Windows, so there is no sealed one to ask about.
  it.skipIf(process.platform === 'win32')('does not opt sealed conversations in to native restart', async () => {
    const workspace = join(cwd, 'native-restart-sealed');
    mkdirSync(workspace);
    const plain = createTestProductRuntime('test-product', {
      HOME: workspace,
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
    });
    await enableSecureConversations(plain);
    // The entry resolves its context with its additions before a key holder is registered on it.
    const sealed = resolveCliRuntimeContext({
      productConfig: plain.config,
      environment: plain.environment,
      providerAdditions: nativeRuntimeProviderAdditions,
    });
    const argv = ['--disable-update-check', '-p', 'fixture prompt'];
    expect(registerLockedKeyHolder(sealed, ['node', 'cli', ...argv], undefined)).toBeDefined();

    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    try {
      const setup = buildCommandSetup(workspace, parseCliArgs(argv),
        { productRuntime: sealed, providerAdditions: nativeRuntimeProviderAdditions },
        'fixture',
      );
      const native = setup.providerDefinitions.find(({ type }) => type === 'native-runtime');
      expect(native).toBeDefined();
      expect(native?.createProvider({
        name: 'native-runtime',
        model: 'fixture-model',
        apiKey: 'synthetic-key',
        apiKeyEnv: 'NATIVE_TEST_TOKEN',
      })).toMatchObject({ continuation: { mode: 'live' } });
    } finally {
      platform.mockRestore();
    }
  });

  it('resolves a saved profile of an added type through the one registry, and refuses an unknown type', () => {
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: join(cwd, 'saved-native-profile'),
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
      NATIVE_TEST_TOKEN: 'synthetic-key',
    });
    const settingsPath = productRuntime.layout.userPaths.settings;
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        providers: {
          saved: {
            type: 'native-runtime',
            model: 'fixture-model',
            apiKey: '$ENV:NATIVE_TEST_TOKEN',
          },
        },
      }),
    );
    const sources = [createNodeHostSettingsSource('user', settingsPath)];
    const added = startProviderDefinitions(
      { providerAdditions: nativeRuntimeProviderAdditions },
      productRuntime,
    );
    expect(readCliProviderSettings(productRuntime, sources, added, 'saved')).toMatchObject({
      name: 'native-runtime',
    });
    const unknown = readCliProviderSettings(
      productRuntime,
      sources,
      startProviderDefinitions({}, productRuntime),
      'saved',
    );
    expect(() => createProviderFromConfig(unknown, startProviderDefinitions({}, productRuntime))).toThrow(
      /Unknown provider: native-runtime/,
    );
  });

  it('offers a provider added by the entry to every site that lists providers', () => {
    const added: TProviderDefinition = {
      type: 'entry-added',
      displayName: 'Entry added',
      createProvider: () => {
        throw new Error('not built here');
      },
    };
    const productRuntime = createTestProductRuntime('test-product', { HOME: cwd });
    const providerAdditions = { definitions: () => [added] };
    const types = (definitions: readonly TProviderDefinition[]): readonly string[] =>
      definitions.map(({ type }) => type);

    const setup = buildCommandSetup(
      cwd,
      { noUpdateCheck: true } as unknown as IParsedCliArgs,
      { productRuntime, providerAdditions },
      '0.0.0-test',
    );
    expect(types(setup.providerDefinitions)).toContain('entry-added');
    // Additions do not make the set the caller's, so child processes still rebuild it.
    expect(setup.callerSuppliedProviderDefinitions).toBe(false);
    expect(types(startProviderDefinitions({ providerAdditions }, productRuntime))).toEqual(
      types(setup.providerDefinitions),
    );
    expect(types(productProviderDefinitions([added])).at(-1)).toBe('entry-added');
    // The worker composition is handed this same set.
    expect(
      createProductSubagentComposition(
        productRuntime,
        modelStepProviderDefinitions(startProviderDefinitions({ providerAdditions }, productRuntime)),
      ).providerDefinitions.map(({ type }) => type),
    ).toContain('entry-added');
  });

  it('gives the factory a connection directory only for a plain, persisted run', () => {
    const productRuntime = createTestProductRuntime('test-product', { HOME: cwd });
    const seen: (TProductConnectionDirectory | undefined)[] = [];
    const providerAdditions = {
      definitions: (inputs: IProductDefinitionInputs) => {
        seen.push(inputs.connectionDirectory);
        return [];
      },
    };
    startProviderDefinitions({ providerAdditions }, productRuntime, true);
    startProviderDefinitions({ providerAdditions }, productRuntime);
    expect(seen.map((entry) => typeof entry)).toEqual(['function', 'undefined']);
    // The directory is the one the journal store keeps for that connection, inside its session's
    // journal directory, and a session id with a dot is a session id.
    const connection = { sessionId: 'session.one', connectionId: 'connection-1' };
    const resolved = seen[0]!(connection);
    expect(resolved).toEqual({
      directory: join(
        productRuntime.layout.userPaths.sessions,
        SESSION_JOURNALS_DIRECTORY,
        'session.one',
        'connections',
        'connection-1',
      ),
      stateRoot: productRuntime.layout.userRoot,
    });
    expect(statSync(resolved.directory).isDirectory()).toBe(true);
  });

  it('applies to the child-process subagent composition the same way', () => {
    const { providerDefinitions } = createProductSubagentComposition(
      createTestProductRuntime('test-product', { HOME: cwd }),
      modelStepProviderDefinitions(productProviderDefinitions()),
    );

    expect(webSearchEnabled(providerDefinitions, ANTHROPIC)).toBe(true);
    expect(
      webSearchEnabled(providerDefinitions, {
        ...ANTHROPIC,
        options: { nativeWebTools: { webSearch: false } },
      }),
    ).toBe(false);
  });

  it('uses a caller-supplied set as given, without layering the default onto it', () => {
    const supplied = productProviderDefinitions().map((definition) => ({ ...definition }));
    const setup = buildCommandSetup(
      cwd,
      { noUpdateCheck: true } as unknown as IParsedCliArgs,
      {
        productRuntime: createTestProductRuntime('test-product', { HOME: cwd }),
        providerDefinitions: supplied,
      },
      '0.0.0-test',
    );

    expect(setup.providerDefinitions).toBe(supplied);
    expect(setup.callerSuppliedProviderDefinitions).toBe(true);
  });
});

describe('modelStepProviderDefinitions', () => {
  const managed: IManagedRunProvider = createScriptedManagedProvider([{ reply: 'done' }], {
    name: 'managed',
  }).provider;
  const createManaged = vi.fn(() => managed);
  const definitions: TProviderDefinition[] = [
    { type: 'managed', executionKind: 'managed-run', createProvider: createManaged },
    ...productProviderDefinitions(),
  ];

  it('drops a definition declaring the managed-run kind, before anything is built', () => {
    const types = modelStepProviderDefinitions(definitions).map(({ type }) => type);
    expect(types).not.toContain('managed');
    expect(types).toContain(ANTHROPIC.name);
    expect(createManaged).not.toHaveBeenCalled();
  });

  it('builds model-step providers unchanged', () => {
    expect(
      definitionFor(modelStepProviderDefinitions(definitions), ANTHROPIC.name).createProvider(
        ANTHROPIC,
      ).name,
    ).toBe(ANTHROPIC.name);
  });
});
