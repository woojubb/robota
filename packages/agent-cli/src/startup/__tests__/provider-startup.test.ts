import {
  createTestProductEnvironment,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { rmSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IParsedCliArgs } from '../../utils/cli-args.js';
import {
  ensureConfig,
  formatMissingProviderConfigMessage,
  handleProviderConfigurationArgs,
  runInteractiveProviderSetup,
} from '../provider-startup.js';
import type { IProviderDefinition } from '@robota-sdk/agent-core';
import type { ITerminalOutput, ISpinner } from '@robota-sdk/agent-core';
import {
  createWorkspaceProjectSettingsWriter,
  type ICommandHostContext,
} from '@robota-sdk/agent-framework';
import { createTrustedWorkspaceProjectAccess } from '../../__tests__/helpers/trusted-workspace-project-access.js';
import { createCliWorkspaceComposition } from '../workspace-project-composition.js';
import { resolveCliRuntimeContext } from '../product-bootstrap.js';
import { routeProjectSetup, runProjectSetupWithoutStores } from '../project-setup-routing.js';
import { buildCommandSetup, createProviderSetupHost } from '../command-setup.js';
import { createStartupProviderInteraction } from '../../cli-input.js';
import { requireCapability } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { createNativeRuntimeProviderDefinition } from '@robota-sdk/agent-provider-native-runtime';
import { nativeRuntimeProviderAdditions } from '../../product/native-runtime-additions.js';
import { startProviderDefinitions } from '../../product/provider-definitions.js';
import { parseCliArgs } from '../../utils/cli-args.js';
import { MODEL_STEP_CAPABILITIES } from '../../__tests__/helpers/execution-capabilities.js';

const NOOP_TERMINAL: ITerminalOutput = {
  write: () => {},
  writeLine: () => {},
  writeMarkdown: () => {},
  writeError: () => {},
  prompt: () => Promise.resolve(''),
  select: () => Promise.resolve(0),
  spinner: (): ISpinner => ({ stop: () => {}, update: () => {} }),
};

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-provider-startup-test-')));
const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_STDIN_TTY = process.stdin.isTTY;
const ORIGINAL_STDOUT_TTY = process.stdout.isTTY;
const openaiDefaults = {
  apiKey: '$ENV:OPENAI_API_KEY',
};
const providerDefinitions: readonly IProviderDefinition[] = [
  {
    type: 'anthropic',
    displayName: 'Anthropic',
    defaults: { model: 'claude-sonnet-4-6' },
    setupSteps: [
      { key: 'apiKey', title: 'Anthropic API key', required: true, masked: true },
      { key: 'model', title: 'Anthropic model', defaultValue: 'claude-sonnet-4-6' },
    ],
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
  {
    type: 'openai',
    displayName: 'OpenAI',
    defaults: openaiDefaults,
    setupSteps: [
      {
        key: 'model',
        title: 'OpenAI model',
        required: true,
      },
      {
        key: 'apiKey',
        title: 'OpenAI API key',
        defaultValue: openaiDefaults.apiKey,
        masked: true,
      },
    ],
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
  {
    type: 'qwen',
    displayName: 'Qwen',
    description: 'Alibaba Cloud Model Studio',
    defaults: {
      model: 'qwen-plus',
      apiKey: '$ENV:DASHSCOPE_API_KEY',
      baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    },
    setupSteps: [
      {
        key: 'baseURL',
        title: 'Qwen OpenAI-compatible base URL',
        defaultValue: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      },
      { key: 'model', title: 'Qwen model', defaultValue: 'qwen-plus' },
      {
        key: 'apiKey',
        title: 'Qwen Model Studio API key',
        defaultValue: '$ENV:DASHSCOPE_API_KEY',
        masked: true,
      },
    ],
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
  {
    type: 'deepseek',
    displayName: 'DeepSeek',
    description: 'DeepSeek OpenAI-compatible endpoint',
    defaults: {
      model: 'deepseek-v4-flash',
      apiKey: '$ENV:DEEPSEEK_API_KEY',
      baseURL: 'https://api.deepseek.com',
    },
    setupSteps: [
      {
        key: 'baseURL',
        title: 'DeepSeek OpenAI-compatible base URL',
        defaultValue: 'https://api.deepseek.com',
      },
      { key: 'model', title: 'DeepSeek model', defaultValue: 'deepseek-v4-flash' },
      {
        key: 'apiKey',
        title: 'DeepSeek API key',
        defaultValue: '$ENV:DEEPSEEK_API_KEY',
        masked: true,
      },
    ],
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
];

function baseArgs(): IParsedCliArgs {
  return {
    positional: [],
    help: false,
    printMode: false,
    serve: false,
    open: false,
    continueMode: false,
    resumeId: undefined,
    language: undefined,
    permissionMode: undefined,
    maxTurns: undefined,
    goal: undefined,
    goalMaxIterations: undefined,
    forkSession: false,
    sessionName: undefined,
    outputFormat: undefined,
    format: undefined,
    summary: undefined,
    source: undefined,
    systemPrompt: undefined,
    appendSystemPrompt: undefined,
    taskFile: undefined,
    version: false,
    reset: false,
    bare: false,
    safeMode: false,
    allowedTools: undefined,
    deniedTools: undefined,
    model: undefined,
    preset: undefined,
    noSessionPersistence: false,
    jsonSchema: undefined,
    configure: false,
    configureProvider: undefined,
    provider: undefined,
    sessionLog: undefined,
    providerType: undefined,
    baseURL: undefined,
    apiKey: undefined,
    apiKeyEnv: undefined,
    setCurrent: false,
    settingsScope: undefined,
    checkUpdate: false,
    disableUpdateCheck: false,
    dryRun: false,
    yes: false,
    memory: undefined,
    memoryAutoSave: false,
    screenReader: undefined,
    reducedMotion: undefined,
  };
}

function readUserSettings(home: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, '.test-product', 'settings.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
}

async function projectSettingsAccess(project: string, home: string) {
  mkdirSync(project, { recursive: true });
  const projectAccess = await createTrustedWorkspaceProjectAccess(project);
  const projectSettingsWriter = createWorkspaceProjectSettingsWriter(projectAccess.authority, {
    status: 'approved',
    target: 'project-local',
    relativePath: join('.test-product', 'settings.local.json'),
    purpose: 'provider startup test',
  });
  const composition = createCliWorkspaceComposition({
    productRuntime: createTestProductRuntime('test-product', { HOME: home }),
    cwd: project,
    userHome: home,
    projectAccess,
    projectSettingsWriter,
  });
  return {
    cliName: 'test-product',
    env: {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    },
    settingsSources: composition.settingsSources,
    settingsStores: composition.settingsStores,
  };
}

describe('provider startup', () => {
  // Whatever keys the shell running the suite exports, a test sees only the ones it sets.
  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', undefined);
    vi.stubEnv('DASHSCOPE_API_KEY', undefined);
    vi.stubEnv('DEEPSEEK_API_KEY', undefined);
  });
  afterEach(() => {
    process.env.HOME = ORIGINAL_HOME;
    vi.unstubAllEnvs();
    Object.defineProperty(process.stdin, 'isTTY', {
      value: ORIGINAL_STDIN_TTY,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: ORIGINAL_STDOUT_TTY,
      configurable: true,
    });
    rmSync(TMP_BASE, { recursive: true, force: true });
  });

  it('shows the required credential reference in the native setup example', () => {
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: join(TMP_BASE, 'native-example'),
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
    });
    const definitions = startProviderDefinitions(
      { providerAdditions: nativeRuntimeProviderAdditions },
      productRuntime,
    );
    expect(formatMissingProviderConfigMessage(definitions, 'test-product')).toContain(
      '--configure-provider native-runtime --type native-runtime --model <model> --api-key-env <ENV_NAME> --set-current',
    );
  });

  it.each(['native-runtime', 'anthropic'])(
    'keeps the current account when %s setup or selection uses a subscription credential',
    async (type) => {
      const home = join(TMP_BASE, 'invalid-' + type);
      const token = 'sk-ant-oat01-synthetic-private';
      const productRuntime = createTestProductRuntime('test-product', {
        HOME: home,
        NATIVE_RUNTIME_ROOT: '/owner/runtime',
        CUSTOM_KEY: token,
        CLAUDE_CODE_OAUTH_TOKEN: 'opaque',
      });
      const path = productRuntime.layout.userPaths.settings;
      writeJson(path, {
        currentProvider: 'existing',
        providers: {
          existing: { type: 'openai', model: 'test', apiKey: '$ENV:OTHER_KEY' },
          saved: { type, model: 'test', apiKey: '$ENV:CUSTOM_KEY' },
        },
      });
      const before = readFileSync(path, 'utf8');
      const setup = ['--configure-provider', 'new', '--type', type, '--model', 'test'];
      for (const flags of [
        [...setup, '--api-key-env', 'CLAUDE_CODE_OAUTH_TOKEN'],
        [...setup, '--api-key-env', 'CUSTOM_KEY'],
        [...setup, '--api-key-env', token],
        ['--provider', 'saved'],
      ]) {
        const result = runProjectSetupWithoutStores({
          cwd: home,
          args: parseCliArgs([...flags, '--set-current']),
          startOptions: { productRuntime, providerAdditions: nativeRuntimeProviderAdditions },
          terminal: NOOP_TERMINAL,
        });
        await expect(result).rejects.toThrow(/Console API key.*Claude Code/);
        await expect(result).rejects.not.toThrow(token);
        expect(readFileSync(path, 'utf8')).toBe(before);
      }
    },
  );

  it('refuses project-local setup when only the user store is authorized', async () => {
    const home = join(TMP_BASE, 'user-only');
    const productRuntime = createTestProductRuntime('test-product', { HOME: home });
    const path = productRuntime.layout.userPaths.settings;
    writeJson(path, { language: 'en' });
    const before = readFileSync(path, 'utf8');
    const setup = ['--configure-provider', 'new', '--type', 'openai', '--model', 'test'];

    await expect(
      runProjectSetupWithoutStores({
        cwd: home,
        args: parseCliArgs([
          ...setup,
          '--api-key-env',
          'FIXTURE_KEY',
          '--settings-scope',
          'project-local',
        ]),
        startOptions: { productRuntime },
        terminal: NOOP_TERMINAL,
      }),
    ).rejects.toThrow('No authorized project-local settings store is available.');
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('keeps settings untouched when the standalone provider setup receives a literal native credential', async () => {
    const home = join(TMP_BASE, 'native-flags');
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: home,
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
      FIXTURE_NATIVE_TOKEN: 'synthetic-native-token',
    });
    const settingsPath = productRuntime.layout.userPaths.settings;
    writeJson(settingsPath, { language: 'en' });
    const previous = readFileSync(settingsPath, 'utf8');
    const common = [
      '--configure-provider',
      'native',
      '--type',
      'native-runtime',
      '--model',
      'fixture-model',
      '--set-current',
    ];
    const setup = (flags: readonly string[]) =>
      runProjectSetupWithoutStores({
        cwd: home,
        args: parseCliArgs([...common, ...flags]),
        startOptions: { productRuntime, providerAdditions: nativeRuntimeProviderAdditions },
        terminal: NOOP_TERMINAL,
      });

    await expect(setup(['--api-key', 'synthetic-native-token'])).rejects.toThrow(
      'Provider native-runtime requires a credential reference',
    );
    expect(readFileSync(settingsPath, 'utf8')).toBe(previous);

    await setup(['--api-key-env', 'FIXTURE_NATIVE_TOKEN']);
    expect(readUserSettings(home)).toMatchObject({
      language: 'en',
      currentProvider: 'native',
      providers: { native: { apiKey: '$ENV:FIXTURE_NATIVE_TOKEN' } },
    });
    expect(readFileSync(settingsPath, 'utf8')).not.toContain('synthetic-native-token');
  });

  it('asks again until a credential held as a reference is given as one, in the wizard and in /provider add', async () => {
    const home = join(TMP_BASE, 'native-interactive');
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: home,
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
      FIXTURE_NATIVE_TOKEN: 'synthetic-native-token',
    });
    const settingsPath = productRuntime.layout.userPaths.settings;
    writeJson(settingsPath, { language: 'en' });
    const workspace = createCliWorkspaceComposition({ cwd: home, productRuntime });
    const definitions = startProviderDefinitions(
      { providerAdditions: nativeRuntimeProviderAdditions },
      productRuntime,
    );
    const connect = vi.fn();
    const { providerConnectionHost } = createProviderSetupHost(
      {
        productRuntime,
        providerConnectionHost: {
          connect,
          resolveCredential: async (config) => config,
          getResolvedSecrets: () => [],
          shutdown: () => {},
        },
      },
      productRuntime,
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Every secret prompt answers the literal first and the reference after, so a prompt that
    // accepted the literal would save it.
    const credentialPrompts: string[] = [];
    const answerFor = (): ((label: string, masked?: boolean) => Promise<string>) => {
      const seen: string[] = [];
      return async (label, masked) => {
        if (masked === true) {
          const answer = seen.length === 0 ? 'synthetic-native-token' : '$ENV:FIXTURE_NATIVE_TOKEN';
          seen.push(answer);
          credentialPrompts.push(label);
          return answer;
        }
        return label.includes('model') || label.includes('Model') ? 'fixture-model' : '1';
      };
    };
    const wizard = answerFor();
    const answers = ['1', 'native-runtime'];
    const wizardInput = async (label: string, masked?: boolean) =>
      masked === true ? wizard(label, masked) : (answers.shift() ?? wizard(label, masked));

    try {
      await runInteractiveProviderSetup(
        home,
        parseCliArgs(['--configure']),
        wizardInput,
        NOOP_TERMINAL,
        definitions,
        {
          cliName: 'test-product',
          env: productRuntime.environment,
          settingsSources: workspace.settingsSources,
          settingsStores: workspace.settingsStores,
          connectionHost: providerConnectionHost,
          interaction: createStartupProviderInteraction(wizardInput),
        },
      );
      expect(credentialPrompts).toHaveLength(2);
      expect(readUserSettings(home)).toMatchObject({
        providers: { 'native-runtime': { apiKey: '$ENV:FIXTURE_NATIVE_TOKEN' } },
      });
      expect(readFileSync(settingsPath, 'utf8')).not.toContain('synthetic-native-token');

      writeJson(settingsPath, { language: 'en' });
      const command = buildCommandSetup(
        home,
        parseCliArgs([]),
        { productRuntime, providerAdditions: nativeRuntimeProviderAdditions },
        'fixture',
      )
        .baseCommandModules.find(({ name }) => name === 'agent-command-provider')
        ?.systemCommands?.find(({ name }) => name === 'provider');
      if (command === undefined) throw new Error('Missing /provider command.');
      credentialPrompts.length = 0;
      const interaction = createStartupProviderInteraction(answerFor());
      await expect(
        command.execute(
          { getUserInteraction: () => interaction } as ICommandHostContext,
          'add native-runtime',
        ),
      ).resolves.toMatchObject({ success: true });
      expect(credentialPrompts).toHaveLength(2);
      expect(readFileSync(settingsPath, 'utf8')).not.toContain('synthetic-native-token');
      expect(connect).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses a switch to a managed profile by the capability the session lacks, and puts the settings back', async () => {
    const home = join(TMP_BASE, 'native-hot-swap');
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: home,
      NATIVE_RUNTIME_ROOT: '/owner/runtime',
      FIXTURE_NATIVE_TOKEN: 'synthetic-native-token',
    });
    const settingsPath = productRuntime.layout.userPaths.settings;
    const initial = {
      currentProvider: 'ordinary',
      providers: {
        ordinary: { type: 'openai', model: 'gpt-4o', apiKey: 'synthetic-openai-key' },
        other: { type: 'openai', model: 'gpt-4o-mini', apiKey: 'synthetic-openai-key' },
        native: {
          type: 'native-runtime',
          model: 'fixture-native-model',
          apiKey: '$ENV:FIXTURE_NATIVE_TOKEN',
        },
      },
    };
    writeJson(settingsPath, initial);
    const original = readFileSync(settingsPath, 'utf8');
    const provider = buildCommandSetup(
      home,
      parseCliArgs([]),
      { productRuntime, providerAdditions: nativeRuntimeProviderAdditions },
      'fixture',
    )
      .baseCommandModules.flatMap(({ systemCommands }) => systemCommands ?? [])
      .find(({ name }) => name === 'provider');
    if (provider === undefined) throw new Error('Missing provider command.');
    const managed = createScriptedManagedProvider([{ reply: 'done' }], {
      name: 'native-runtime',
    }).provider;
    const context = {
      getUserInteraction: () => undefined,
      getSession: () => ({ getExecutionCapabilities: () => MODEL_STEP_CAPABILITIES }),
      // The session's own refusal, as `session.setProvider` raises it for a provider that cannot be reconfigured.
      switchProvider: async (profile: string) => {
        if (profile === 'native')
          requireCapability(managed, 'reconfiguration', 'changing the provider');
      },
    } as unknown as ICommandHostContext;

    await expect(provider.execute(context, 'switch native')).resolves.toMatchObject({
      success: false,
      message: expect.stringContaining('reconfiguration'),
    });
    // A refused switch writes the previous document back, so it is the same document, not the same bytes.
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual(JSON.parse(original));
    await expect(provider.execute(context, 'switch other')).resolves.toMatchObject({
      success: true,
    });
    expect(readUserSettings(home)).toMatchObject({ currentProvider: 'other' });
  });

  it.each([
    { userType: 'openai', projectType: 'native-runtime', success: false },
    { userType: 'native-runtime', projectType: 'openai', success: true },
  ])(
    'uses the effective project provider when $userType in user settings is overridden by $projectType',
    async ({ userType, projectType, success }) => {
      const home = join(TMP_BASE, 'native-layered-switch');
      const cwd = join(home, 'workspace');
      const productRuntime = createTestProductRuntime('test-product', {
        HOME: home,
        NATIVE_RUNTIME_ROOT: '/owner/runtime',
        FIXTURE_NATIVE_TOKEN: 'synthetic-native-token',
      });
      const settingsPath = productRuntime.layout.userPaths.settings;
      const projectSettingsPath = join(cwd, '.test-product', 'settings.json');
      const profile = (type: string) => ({
        type,
        model: 'fixture-model',
        apiKey: '$ENV:FIXTURE_NATIVE_TOKEN',
      });
      writeJson(settingsPath, {
        currentProvider: 'ordinary',
        providers: { ordinary: profile('openai'), shared: profile(userType) },
      });
      writeJson(projectSettingsPath, { providers: { shared: profile(projectType) } });
      const userBefore = readFileSync(settingsPath, 'utf8');
      const projectBefore = readFileSync(projectSettingsPath, 'utf8');
      const projectAccess = await createTrustedWorkspaceProjectAccess(cwd, productRuntime);
      const provider = buildCommandSetup(
        cwd,
        parseCliArgs([]),
        { productRuntime, projectAccess, providerAdditions: nativeRuntimeProviderAdditions },
        'fixture',
      )
        .baseCommandModules.flatMap(({ systemCommands }) => systemCommands ?? [])
        .find(({ name }) => name === 'provider');
      if (provider === undefined) throw new Error('Missing provider command.');
      const result = await provider.execute(
        {
          getUserInteraction: () => undefined,
          getSession: () => ({ getExecutionCapabilities: () => MODEL_STEP_CAPABILITIES }),
          // The session takes the effective provider unless it is the native one, which it refuses.
          switchProvider: async () => {
            if (!success) throw new Error('this session cannot take that provider');
          },
        } as unknown as ICommandHostContext,
        'switch shared',
      );
      expect(result.success).toBe(success);
      if (success) {
        expect(readUserSettings(home)).toMatchObject({ currentProvider: 'shared' });
      } else {
        expect(result.message).toContain('Could not switch');
        expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual(JSON.parse(userBefore));
      }
      expect(readFileSync(projectSettingsPath, 'utf8')).toBe(projectBefore);
    },
  );

  it('writes OpenAI settings during interactive setup', async () => {
    const home = join(TMP_BASE, 'home-openai');
    process.env.HOME = home;
    vi.stubEnv('OPENAI_API_KEY', 'sk-openai-from-env');
    const answers = ['1', 'openai', 'gpt-4o', '', 'ko'];
    const promptInput = async (): Promise<string> => answers.shift() ?? '';

    await runInteractiveProviderSetup(
      join(TMP_BASE, 'project'),
      baseArgs(),
      promptInput,
      NOOP_TERMINAL,
      providerDefinitions,
      await projectSettingsAccess(join(TMP_BASE, 'project'), home),
    );

    const settings = readUserSettings(home);
    const providers = settings.providers as Record<string, Record<string, unknown>>;
    expect(settings.currentProvider).toBe('openai');
    expect(settings.language).toBe('ko');
    expect(providers['openai']).toMatchObject({
      type: 'openai',
      model: 'gpt-4o',
      apiKey: openaiDefaults.apiKey,
    });
    expect(providers.anthropic).toBeUndefined();
  });

  it('writes provider selected from the first-run provider list', async () => {
    const home = join(TMP_BASE, 'home-qwen');
    process.env.HOME = home;
    vi.stubEnv('DASHSCOPE_API_KEY', 'dashscope-key');
    const answers = ['1', '3', '', '', '', 'ko'];
    const prompts: string[] = [];
    const promptInput = async (label: string): Promise<string> => {
      prompts.push(label);
      return answers.shift() ?? '';
    };

    await runInteractiveProviderSetup(
      join(TMP_BASE, 'project'),
      baseArgs(),
      promptInput,
      NOOP_TERMINAL,
      providerDefinitions,
      await projectSettingsAccess(join(TMP_BASE, 'project'), home),
    );

    const settings = readUserSettings(home);
    const providers = settings.providers as Record<string, Record<string, unknown>>;
    expect(prompts[1]).toContain('Select provider');
    expect(prompts[1]).toContain('Qwen (qwen)');
    expect(settings.currentProvider).toBe('qwen');
    expect(settings.language).toBe('ko');
    expect(providers['qwen']).toMatchObject({
      type: 'qwen',
      model: 'qwen-plus',
      apiKey: '$ENV:DASHSCOPE_API_KEY',
      baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    });
  });

  it('writes a DeepSeek profile from provider-owned setup metadata', async () => {
    const home = join(TMP_BASE, 'home-deepseek');
    process.env.HOME = home;
    vi.stubEnv('DEEPSEEK_API_KEY', 'deepseek-key');
    const answers = ['1', '4', '', '', '', 'ko'];
    const prompts: string[] = [];
    const promptInput = async (label: string): Promise<string> => {
      prompts.push(label);
      return answers.shift() ?? '';
    };

    await runInteractiveProviderSetup(
      join(TMP_BASE, 'project'),
      baseArgs(),
      promptInput,
      NOOP_TERMINAL,
      providerDefinitions,
      await projectSettingsAccess(join(TMP_BASE, 'project'), home),
    );

    const settings = readUserSettings(home);
    const providers = settings.providers as Record<string, Record<string, unknown>>;
    expect(prompts[1]).toContain('DeepSeek (deepseek)');
    expect(settings.currentProvider).toBe('deepseek');
    expect(settings.language).toBe('ko');
    expect(providers['deepseek']).toMatchObject({
      type: 'deepseek',
      model: 'deepseek-v4-flash',
      apiKey: '$ENV:DEEPSEEK_API_KEY',
      baseURL: 'https://api.deepseek.com',
    });
  });

  it('does not prompt in non-interactive missing-config mode', async () => {
    process.env.HOME = join(TMP_BASE, 'home-missing');
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    let prompted = false;
    const promptInput = async (): Promise<string> => {
      prompted = true;
      return '';
    };

    const args = { ...baseArgs(), provider: 'missing-profile' };
    await expect(
      ensureConfig(
        join(TMP_BASE, 'project'),
        args,
        promptInput,
        NOOP_TERMINAL,
        providerDefinitions,
        false,
        await projectSettingsAccess(join(TMP_BASE, 'project'), join(TMP_BASE, 'home-missing')),
      ),
    ).rejects.toThrow('No provider configuration found');
    expect(prompted).toBe(false);
  });

  it('validates the merged active provider instead of any individually valid settings file', async () => {
    const home = join(TMP_BASE, 'home-merged-active');
    const project = join(TMP_BASE, 'project-merged-active');
    process.env.HOME = home;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    writeJson(join(home, '.test-product', 'settings.json'), {
      provider: {
        name: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKey: 'sk-ant-test',
      },
    });
    writeJson(join(project, '.test-product', 'settings.local.json'), {
      currentProvider: 'qwen',
      providers: {
        qwen: {
          type: 'qwen',
          model: 'qwen-plus',
          apiKey: '$ENV:DASHSCOPE_API_KEY',
        },
      },
    });
    let prompted = false;
    const promptInput = async (): Promise<string> => {
      prompted = true;
      return '';
    };

    await expect(
      ensureConfig(
        project,
        baseArgs(),
        promptInput,
        NOOP_TERMINAL,
        providerDefinitions,
        false,
        await projectSettingsAccess(project, home),
      ),
    ).rejects.toThrow('No provider configuration found');
    expect(prompted).toBe(false);
  });

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'writes startup setup to project-local settings when project currentProvider masks user settings',
    async () => {
      const home = join(TMP_BASE, 'home-project-active');
      const project = join(TMP_BASE, 'project-active');
      process.env.HOME = home;
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      writeJson(join(home, '.test-product', 'settings.json'), {
        provider: {
          name: 'anthropic',
          model: 'claude-sonnet-4-6',
          apiKey: 'sk-ant-user',
        },
      });
      writeJson(join(project, '.test-product', 'settings.local.json'), {
        currentProvider: 'qwen',
        providers: {
          qwen: {
            type: 'qwen',
            model: 'qwen-plus',
            apiKey: '$ENV:DASHSCOPE_API_KEY',
          },
        },
      });
      const answers = ['1', '1', 'sk-ant-project', '', 'ko'];
      const promptInput = async (): Promise<string> => answers.shift() ?? '';

      await ensureConfig(
        project,
        baseArgs(),
        promptInput,
        NOOP_TERMINAL,
        providerDefinitions,
        true,
        await projectSettingsAccess(project, home),
      );

      const settings = JSON.parse(
        readFileSync(join(project, '.test-product', 'settings.local.json'), 'utf8'),
      ) as {
        currentProvider?: string;
        language?: string;
        providers?: Record<string, Record<string, unknown>>;
      };
      expect(settings.currentProvider).toBe('anthropic');
      expect(settings.language).toBe('ko');
      expect(settings.providers?.['anthropic']).toMatchObject({
        type: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKey: 'sk-ant-project',
      });
      expect(settings.providers?.qwen).toMatchObject({
        type: 'qwen',
        model: 'qwen-plus',
      });
    },
  );

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'sets current provider in the effective project-local settings scope by default',
    async () => {
      const home = join(TMP_BASE, 'home-provider-switch');
      const project = join(TMP_BASE, 'project-provider-switch');
      process.env.HOME = home;
      writeJson(join(home, '.test-product', 'settings.json'), {
        currentProvider: 'anthropic',
        providers: {
          anthropic: {
            type: 'anthropic',
            model: 'claude-sonnet-4-6',
            apiKey: 'sk-ant-user',
          },
        },
      });
      writeJson(join(project, '.test-product', 'settings.local.json'), {
        currentProvider: 'anthropic',
        providers: {
          qwen: {
            type: 'qwen',
            model: 'qwen-plus',
            apiKey: '$ENV:DASHSCOPE_API_KEY',
          },
        },
      });

      const handled = await handleProviderConfigurationArgs(
        project,
        { ...baseArgs(), provider: 'qwen', setCurrent: true },
        NOOP_TERMINAL,
        providerDefinitions,
        await projectSettingsAccess(project, home),
      );

      const userSettings = JSON.parse(
        readFileSync(join(home, '.test-product', 'settings.json'), 'utf8'),
      ) as { currentProvider?: string };
      const projectSettings = JSON.parse(
        readFileSync(join(project, '.test-product', 'settings.local.json'), 'utf8'),
      ) as { currentProvider?: string };
      expect(handled).toBe(true);
      expect(userSettings.currentProvider).toBe('anthropic');
      expect(projectSettings.currentProvider).toBe('qwen');
    },
  );

  it('formats missing-config guidance from injected provider definitions', () => {
    const message = formatMissingProviderConfigMessage(providerDefinitions, 'test-product');

    expect(message).toContain('Supported providers: anthropic, openai, qwen');
    expect(message).toContain(
      'test-product --configure-provider qwen --type qwen --base-url <url> --model <model> --api-key-env <ENV_NAME> --set-current',
    );
    expect(message).not.toContain('supergemma4-26b-uncensored-v2');
  });

  it('configures an env-referenced provider using the selected host snapshot', async () => {
    const home = join(TMP_BASE, 'home-selected-provider-key');
    const project = join(TMP_BASE, 'project-selected-provider-key');
    const access = await projectSettingsAccess(project, home);
    const filePath = join(TMP_BASE, 'selected-provider.env');
    writeFileSync(
      filePath,
      Object.entries({
        ...createTestProductEnvironment('test-product'),
        SELECTED_PROVIDER_KEY: 'synthetic-selected-key',
      })
        .map(([key, value]) => `${key}=${value}`)
        .join('\n'),
    );
    const runtime = resolveCliRuntimeContext({
      environment: { HOME: home, PRODUCT_CONFIG_FILE: filePath },
    });
    delete process.env.SELECTED_PROVIDER_KEY;

    const handled = await handleProviderConfigurationArgs(
      project,
      {
        ...baseArgs(),
        configureProvider: 'openai',
        providerType: 'openai',
        model: 'gpt-test',
        apiKeyEnv: 'SELECTED_PROVIDER_KEY',
        setCurrent: true,
      },
      NOOP_TERMINAL,
      providerDefinitions,
      { ...access, env: runtime.environment },
    );

    expect(handled).toBe(true);
    expect(readUserSettings(home).providers).toMatchObject({
      openai: { apiKey: '$ENV:SELECTED_PROVIDER_KEY' },
    });
  });
});
