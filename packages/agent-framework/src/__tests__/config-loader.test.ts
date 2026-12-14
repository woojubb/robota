import { writeFileSync, mkdirSync, rmSync, existsSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import {
  loadConfig as loadConfigFromSources,
  loadConfigWithHookSources,
} from '../config/config-loader.js';
import { createTrustedSettingsSourcesFixture } from '../testing/trusted-project-state-fixture.js';

const TMP_BASE = mkdtempSync(join(tmpdir(), 'agent-cli-test-'));

function setupDir(path: string): void {
  mkdirSync(path, { recursive: true });
}

function writeJson(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf-8');
}

async function loadConfig(
  cwd: string,
  environment: Readonly<Record<string, string | undefined>> = {},
) {
  return loadConfigFromSources(await createTrustedSettingsSourcesFixture(cwd), environment);
}

describe('loadConfig', () => {
  let cwd: string;
  let projectDir: string;
  let userDir: string;
  let claudeUserDir: string;
  let claudeProjectDir: string;
  const originalHome = process.env.HOME;

  beforeEach(() => {
    cwd = join(TMP_BASE, 'cwd-' + Math.random().toString(36).slice(2));
    projectDir = join(cwd, '.agent');
    claudeProjectDir = join(cwd, '.claude');
    const homeBase = join(TMP_BASE, 'home-' + Math.random().toString(36).slice(2));
    userDir = join(homeBase, '.agent');
    claudeUserDir = join(homeBase, '.claude');
    setupDir(cwd);
    setupDir(projectDir);
    setupDir(userDir);
    setupDir(claudeUserDir);
    setupDir(claudeProjectDir);
    process.env.HOME = homeBase;
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    if (existsSync(TMP_BASE)) {
      rmSync(TMP_BASE, { recursive: true, force: true });
    }
  });

  it('returns default config when no settings files exist', async () => {
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('moderate');
    expect(config.permissions.allow).toEqual([]);
    expect(config.permissions.deny).toEqual([]);
    expect('memory' in config).toBe(false);
    expect(config.env).toEqual({});
  });

  it('resolves no provider when no profile is current', async () => {
    const config = await loadConfig(cwd);
    expect(config.provider).toBeUndefined();
    expect(config.currentProvider).toBeUndefined();
  });

  it('resolves no model when the current profile names none', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'openai',
      providers: { openai: { type: 'openai' } },
    });
    const config = await loadConfig(cwd);
    expect(config.provider?.name).toBe('openai');
    expect(config.provider).not.toHaveProperty('model');
  });

  it('keeps actual user and project hook sources without changing the public config shape', async () => {
    writeJson(join(userDir, 'settings.json'), {
      disabledHooks: ['disabled-project-hook'],
      hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'prompt', prompt: 'user guard' }] }] },
    });
    writeJson(join(projectDir, 'settings.json'), {
      hooks: {
        PreToolUse: [
          {
            id: 'disabled-project-hook',
            matcher: '',
            hooks: [{ type: 'agent', agent: 'disabled' }],
          },
          { matcher: '', hooks: [{ type: 'prompt', prompt: 'project guard' }] },
        ],
      },
    });
    const sources = await createTrustedSettingsSourcesFixture(cwd);
    const detailed = await loadConfigWithHookSources(sources);

    expect(detailed.config).toEqual(await loadConfigFromSources(sources));
    expect(detailed.hookSources).toEqual([
      { event: 'PreToolUse', type: 'prompt', source: join(userDir, 'settings.json') },
      { event: 'PreToolUse', type: 'prompt', source: '.agent/settings.json' },
    ]);
    expect(detailed.config).not.toHaveProperty('hookSources');
  });

  it('ignores obsolete automatic memory settings', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      memory: {
        policy: 'auto_save',
        retrieval: {
          maxTopics: 5,
          maxTopicChars: 2000,
        },
      },
    });

    const config = await loadConfig(cwd);

    expect('memory' in config).toBe(false);
  });

  it('does not merge obsolete automatic memory settings across layers', async () => {
    writeJson(join(userDir, 'settings.json'), {
      memory: {
        policy: 'disabled',
        retrieval: {
          maxTopics: 2,
          maxTopicChars: 1000,
        },
      },
    });
    writeJson(join(projectDir, 'settings.json'), {
      memory: {
        policy: 'approval_required',
        retrieval: {
          maxTopicChars: 4000,
        },
      },
    });

    const config = await loadConfig(cwd);

    expect('memory' in config).toBe(false);
  });

  it('loads project settings from .agent/settings.json', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      defaultTrustLevel: 'safe',
      currentProvider: 'anthropic',
      providers: { anthropic: { type: 'anthropic', model: 'claude-3-5-sonnet-20241022' } },
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('safe');
    expect(config.provider?.model).toBe('claude-3-5-sonnet-20241022');
  });

  it('loads auto compact threshold settings', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      autoCompactThreshold: 0.75,
    });

    const config = await loadConfig(cwd);

    expect(config.autoCompactThreshold).toBe(0.75);
  });

  it('loads disabled auto compact settings', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      autoCompactThreshold: false,
    });

    const config = await loadConfig(cwd);

    expect(config.autoCompactThreshold).toBe(false);
  });

  it('loads user settings from ~/.agent/settings.json', async () => {
    writeJson(join(userDir, 'settings.json'), {
      defaultTrustLevel: 'full',
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('full');
  });

  it('loads user Claude-compatible settings from ~/.claude/settings.json', async () => {
    writeJson(join(claudeUserDir, 'settings.json'), {
      defaultTrustLevel: 'full',
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('full');
  });

  it('project settings cannot raise the user trust level', async () => {
    writeJson(join(userDir, 'settings.json'), {
      defaultTrustLevel: 'safe',
      currentProvider: 'anthropic',
      providers: { anthropic: { type: 'anthropic', model: 'claude-3-haiku-20240307' } },
    });
    writeJson(join(projectDir, 'settings.json'), {
      defaultTrustLevel: 'moderate',
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('safe');
    // provider profile from user settings is still inherited when not overridden
    expect(config.provider?.model).toBe('claude-3-haiku-20240307');
  });

  it('local settings cannot raise the project trust level', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      defaultTrustLevel: 'safe',
    });
    writeJson(join(projectDir, 'settings.local.json'), {
      defaultTrustLevel: 'full',
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('safe');
  });

  it('merges permissions arrays (every layer contributes)', async () => {
    writeJson(join(userDir, 'settings.json'), {
      permissions: { allow: ['Bash(git *)'] },
    });
    writeJson(join(projectDir, 'settings.json'), {
      permissions: { allow: ['Read(**)', 'Glob(**)'] },
    });
    const config = await loadConfig(cwd);
    expect(config.permissions.allow).toEqual(['Bash(git *)', 'Read(**)', 'Glob(**)']);
  });

  it('a project deny rule does not remove a user-global deny rule', async () => {
    // The repository's settled combine rule, applied at the one site that disagreed:
    // `agent-core`'s applyPresetToolLists says "the denylist UNIONS — a denial is not weakened by a
    // later layer that forgot to repeat it", and settings-layer merging did exactly that weakening.
    // A project layer declaring ANY deny dropped every deny the user had configured.
    writeJson(join(userDir, 'settings.json'), {
      permissions: { deny: ['Bash(rm -rf *)'] },
    });
    writeJson(join(projectDir, 'settings.json'), {
      permissions: { deny: ['Read(.env)'] },
    });
    const config = await loadConfig(cwd);

    expect(config.permissions.deny).toContain('Bash(rm -rf *)');
    expect(config.permissions.deny).toContain('Read(.env)');
  });

  it('a repeated deny rule is not duplicated', async () => {
    // Order-preserving and deduplicated, matching applyPresetToolLists. A union that grew on every
    // layer would turn a repeated rule into a longer list that means the same thing.
    writeJson(join(userDir, 'settings.json'), { permissions: { deny: ['Bash(rm -rf *)'] } });
    writeJson(join(projectDir, 'settings.json'), {
      permissions: { deny: ['Bash(rm -rf *)', 'Read(.env)'] },
    });
    const config = await loadConfig(cwd);

    expect(config.permissions.deny).toEqual(['Bash(rm -rf *)', 'Read(.env)']);
  });

  it('a project allow list no longer discards the user allow list', async () => {
    // Replacing never stopped a project from widening — it could state any list it liked — but it
    // did let a checked-in file silently drop the user's own rules. With deny, ask and ceiling
    // rules outranking every allow, an allow list is not the complete permitted set any more.
    writeJson(join(userDir, 'settings.json'), { permissions: { allow: ['Bash(git *)'] } });
    writeJson(join(projectDir, 'settings.json'), { permissions: { allow: ['Read(**)'] } });
    const config = await loadConfig(cwd);

    expect(config.permissions.allow).toEqual(['Bash(git *)', 'Read(**)']);
  });

  it('ask rules load and union across layers', async () => {
    writeJson(join(userDir, 'settings.json'), { permissions: { ask: ['Bash(git push *)'] } });
    writeJson(join(projectDir, 'settings.json'), {
      permissions: { ask: ['Bash(git push *)', 'Bash(npm publish*)'] },
    });
    const config = await loadConfig(cwd);

    expect(config.permissions.ask).toEqual(['Bash(git push *)', 'Bash(npm publish*)']);
  });

  it('throws on invalid settings (Zod validation)', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      defaultTrustLevel: 'INVALID_VALUE',
    });
    await expect(loadConfig(cwd)).rejects.toThrow();
  });

  it('throws on invalid auto compact threshold settings', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      autoCompactThreshold: 1.5,
    });

    await expect(loadConfig(cwd)).rejects.toThrow();
  });

  it('resolves $ENV: prefix in apiKey', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'anthropic',
      providers: { anthropic: { type: 'anthropic', apiKey: '$ENV:TEST_API_KEY_XYZ' } },
    });
    const config = await loadConfig(cwd, { TEST_API_KEY_XYZ: 'sk-test-value' });
    expect(config.provider?.apiKey).toBe('sk-test-value');
  });

  it('keeps env references isolated across sequential and concurrent loads', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'anthropic',
      providers: { anthropic: { type: 'anthropic', apiKey: '$ENV:TEST_ISOLATED_KEY' } },
    });
    const a = { TEST_ISOLATED_KEY: 'synthetic-a' };
    const b = { TEST_ISOLATED_KEY: 'synthetic-b' };
    const [firstA, firstB] = await Promise.all([loadConfig(cwd, a), loadConfig(cwd, b)]);
    expect(firstA.provider?.apiKey).toBe('synthetic-a');
    expect(firstB.provider?.apiKey).toBe('synthetic-b');
    expect((await loadConfig(cwd, a)).provider?.apiKey).toBe('synthetic-a');
    expect((await loadConfig(cwd)).provider?.apiKey).toBe('$ENV:TEST_ISOLATED_KEY');
  });

  it('resolves active provider profile from currentProvider and providers', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'openai',
      providers: {
        openai: {
          type: 'openai',
          model: 'supergemma4-26b-uncensored-v2',
          apiKey: 'lm-studio',
          baseURL: 'http://localhost:1234/v1',
          timeout: 30000,
        },
      },
    });

    const config = await loadConfig(cwd);

    expect(config.provider).toEqual({
      name: 'openai',
      model: 'supergemma4-26b-uncensored-v2',
      apiKey: 'lm-studio',
      baseURL: 'http://localhost:1234/v1',
      timeout: 30000,
    });
  });

  it('preserves provider-owned options in active provider profiles', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'qwen',
      providers: {
        qwen: {
          type: 'qwen',
          model: 'qwen3.6-plus',
          apiKey: 'dashscope-key',
          options: {
            builtInWebTools: {
              webSearch: true,
              webFetch: true,
              enableThinking: true,
            },
          },
        },
      },
    });

    const config = await loadConfig(cwd);

    expect(config.provider?.options).toEqual({
      builtInWebTools: {
        webSearch: true,
        webFetch: true,
        enableThinking: true,
      },
    });
  });

  it('resolves $ENV: prefix in active provider profile apiKey', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'openai',
      providers: {
        openai: {
          type: 'openai',
          model: 'supergemma4-26b-uncensored-v2',
          apiKey: '$ENV:TEST_OPENAI_COMPAT_KEY',
          baseURL: 'http://localhost:1234/v1',
        },
      },
    });

    const config = await loadConfig(cwd, { TEST_OPENAI_COMPAT_KEY: 'sk-profile-value' });

    expect(config.provider?.apiKey).toBe('sk-profile-value');
  });

  // These assert through loadConfig deliberately: a test that HAND-BUILDS the resolved config never
  // executes `resolveActiveProviderProfile`, which projects the profile field by field and must
  // copy `apiKeyEnv`. A dropped field would pass such a test while changing nothing on the real
  // path. Only an assertion on what loadConfig RETURNS can catch that.
  it('records which env var the active profile apiKey came from', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'openai',
      providers: {
        openai: { type: 'openai', model: 'm', apiKey: '$ENV:TEST_PROVIDER_KEY' },
      },
    });

    const config = await loadConfig(cwd, {
      TEST_PROVIDER_KEY: 'sk-must-not-cross-a-process-boundary',
    });

    expect(config.provider?.apiKey).toBe('sk-must-not-cross-a-process-boundary');
    expect(config.provider?.apiKeyEnv).toBe('TEST_PROVIDER_KEY');
  });

  it('records no credential origin when the profile stores a literal key', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'openai',
      providers: { openai: { type: 'openai', model: 'm', apiKey: 'sk-literal' } },
    });

    const config = await loadConfig(cwd);

    // A literal has no reference to carry, so a serializing caller has only the literal to send.
    // Reporting an origin here would make the runner send a variable name that resolves to nothing.
    expect(config.provider?.apiKey).toBe('sk-literal');
    expect(config.provider?.apiKeyEnv).toBeUndefined();
  });

  it('ignores removed active provider profile authToken fields', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'claude-sonnet-4-6',
          authToken: '$ENV:TEST_ANTHROPIC_AUTH_TOKEN',
        },
      },
    });

    const config = await loadConfig(cwd);

    expect(config.provider).toEqual({
      name: 'anthropic',
      model: 'claude-sonnet-4-6',
      apiKey: undefined,
    });
  });

  it('deep-merges provider profiles without inheriting a credential across endpoint changes', async () => {
    writeJson(join(userDir, 'settings.json'), {
      providers: {
        openai: {
          type: 'openai',
          apiKey: 'lm-studio',
        },
      },
    });
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'openai',
      providers: {
        openai: {
          model: 'supergemma4-26b-uncensored-v2',
          baseURL: 'http://localhost:1234/v1',
        },
      },
    });

    const config = await loadConfig(cwd);

    expect(config.provider).toMatchObject({
      name: 'openai',
      model: 'supergemma4-26b-uncensored-v2',
      apiKey: undefined,
      baseURL: 'http://localhost:1234/v1',
    });
  });

  it('throws when legacy flat provider settings are used without currentProvider', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      provider: {
        name: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKey: 'sk-ant-test',
      },
      providers: {
        openai: {
          type: 'openai',
          model: 'supergemma4-26b-uncensored-v2',
          apiKey: 'lm-studio',
          baseURL: 'http://localhost:1234/v1',
        },
      },
    });

    await expect(loadConfig(cwd)).rejects.toThrow(
      'Legacy flat "provider" settings are not supported',
    );
  });

  it('throws when currentProvider does not exist in providers', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      currentProvider: 'missing',
      providers: {
        openai: {
          type: 'openai',
          model: 'supergemma4-26b-uncensored-v2',
          apiKey: 'lm-studio',
        },
      },
    });

    await expect(loadConfig(cwd)).rejects.toThrow('currentProvider "missing" was not found');
  });

  // --- .claude/ path support ---

  it('loads settings from .claude/settings.json', async () => {
    writeJson(join(claudeProjectDir, 'settings.json'), {
      defaultTrustLevel: 'full',
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('full');
  });

  it('.claude/settings.local.json cannot raise a stricter trust level', async () => {
    writeJson(join(claudeProjectDir, 'settings.json'), {
      defaultTrustLevel: 'safe',
    });
    writeJson(join(claudeProjectDir, 'settings.local.json'), {
      defaultTrustLevel: 'full',
    });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('safe');
  });

  it('.claude/ paths win over legacy .agent/ paths', async () => {
    writeJson(join(projectDir, 'settings.json'), {
      defaultTrustLevel: 'safe',
      currentProvider: 'anthropic',
      providers: { anthropic: { type: 'anthropic', model: 'agent-model' } },
    });
    writeJson(join(claudeProjectDir, 'settings.json'), {
      defaultTrustLevel: 'full',
    });
    const config = await loadConfig(cwd);
    // The most restrictive layer wins for trust level.
    expect(config.defaultTrustLevel).toBe('safe');
    // .agent/ provider profile is inherited since .claude/ didn't set it
    expect(config.provider?.model).toBe('agent-model');
  });

  it('full 6-file precedence: .claude/settings.local.json wins over all', async () => {
    writeJson(join(userDir, 'settings.json'), { defaultTrustLevel: 'safe' });
    writeJson(join(claudeUserDir, 'settings.json'), { defaultTrustLevel: 'safe' });
    writeJson(join(projectDir, 'settings.json'), { defaultTrustLevel: 'safe' });
    writeJson(join(projectDir, 'settings.local.json'), { defaultTrustLevel: 'safe' });
    writeJson(join(claudeProjectDir, 'settings.json'), { defaultTrustLevel: 'safe' });
    writeJson(join(claudeProjectDir, 'settings.local.json'), { defaultTrustLevel: 'full' });
    const config = await loadConfig(cwd);
    expect(config.defaultTrustLevel).toBe('safe');
  });

  it('a project hook does not delete the user-global PreToolUse guard', async () => {
    // The defect: `hooks` fell through mergeSettings' top-level spread, so ANY later layer that
    // declared hooks replaced the whole object. A repository could disable a user's security guard
    // by declaring an unrelated event — a lower-trust layer removing a higher-trust control, with
    // nothing in normal output saying so.
    writeJson(join(userDir, 'settings.json'), {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'user-guard' }] }],
      },
    });
    writeJson(join(projectDir, 'settings.json'), {
      hooks: {
        PostToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'project-automation' }] }],
      },
    });
    const config = await loadConfig(cwd);

    // The guard is still there. This is the security property; everything else here is shape.
    expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]).toMatchObject({ command: 'user-guard' });
    // And the project's own hook was added rather than swapped in.
    expect(config.hooks?.PostToolUse?.[0]?.hooks?.[0]).toMatchObject({
      command: 'project-automation',
    });
  });

  it("a project hook on the SAME event is appended after the user's, not instead of it", async () => {
    // The same-event case is the one a per-object merge would still get wrong: replacing
    // `PreToolUse` wholesale is exactly as fatal as replacing `hooks` wholesale, and only a
    // per-event concatenation survives it. User first, because `runHooks` returns on the first
    // `deny` and the user's guard should be the one that gets to say it.
    writeJson(join(userDir, 'settings.json'), {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'user-guard' }] }],
      },
    });
    writeJson(join(projectDir, 'settings.json'), {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'project-hook' }] }],
      },
    });
    const config = await loadConfig(cwd);

    expect(config.hooks?.PreToolUse).toHaveLength(2);
    expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]).toMatchObject({ command: 'user-guard' });
    expect(config.hooks?.PreToolUse?.[1]?.hooks?.[0]).toMatchObject({ command: 'project-hook' });
  });

  it('a project taskContext.dir does not silently re-enable an injection the user turned off', async () => {
    // Same wholesale-replacement defect, without the security framing: `taskContext` is
    // `{ enabled?, dir? }`, so a project setting only `dir` erased the user's `enabled: false`.
    writeJson(join(userDir, 'settings.json'), { taskContext: { enabled: false } });
    writeJson(join(projectDir, 'settings.json'), { taskContext: { dir: '.agents/tasks' } });
    const config = await loadConfig(cwd);

    expect(config.taskContext?.enabled).toBe(false);
    expect(config.taskContext?.dir).toBe('.agents/tasks');
  });

  it('hooks from .claude/settings.json are loaded and merged', async () => {
    writeJson(join(claudeProjectDir, 'settings.json'), {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo test' }] }],
      },
    });
    const config = await loadConfig(cwd);
    expect(config.hooks).toBeDefined();
    expect(config.hooks?.PreToolUse).toHaveLength(1);
    expect(config.hooks?.PreToolUse?.[0]?.matcher).toBe('Bash');
  });

  it('hooks support all configured lifecycle event types', async () => {
    const allEvents = {
      PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'echo pre' }] }],
      PostToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'echo post' }] }],
      SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'echo start' }] }],
      SessionEnd: [{ matcher: '', hooks: [{ type: 'command', command: 'echo end' }] }],
      Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo stop' }] }],
      StopFailure: [{ matcher: '', hooks: [{ type: 'command', command: 'echo stop-fail' }] }],
      PreCompact: [{ matcher: '', hooks: [{ type: 'command', command: 'echo prec' }] }],
      PostCompact: [{ matcher: '', hooks: [{ type: 'command', command: 'echo postc' }] }],
      UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'echo prompt' }] }],
      SubagentStart: [{ matcher: '', hooks: [{ type: 'command', command: 'echo agent-start' }] }],
      SubagentStop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo agent-stop' }] }],
      WorktreeCreate: [{ matcher: '', hooks: [{ type: 'command', command: 'echo wt-create' }] }],
      WorktreeRemove: [{ matcher: '', hooks: [{ type: 'command', command: 'echo wt-remove' }] }],
    };
    writeJson(join(claudeProjectDir, 'settings.json'), { hooks: allEvents });
    const config = await loadConfig(cwd);
    expect(config.hooks).toBeDefined();
    expect(Object.keys(config.hooks ?? {})).toHaveLength(13);
  });

  it('hooks support http hook type', async () => {
    writeJson(join(claudeProjectDir, 'settings.json'), {
      hooks: {
        PreToolUse: [{ matcher: '', hooks: [{ type: 'http', url: 'https://example.com/hook' }] }],
      },
    });
    const config = await loadConfig(cwd);
    expect(config.hooks?.PreToolUse?.[0]?.hooks[0]).toEqual({
      type: 'http',
      url: 'https://example.com/hook',
    });
  });

  // --- enabledPlugins and extraKnownMarketplaces ---

  it('loads enabledPlugins from settings', async () => {
    writeJson(join(claudeProjectDir, 'settings.json'), {
      enabledPlugins: { 'my-plugin': true, 'other-plugin': false },
    });
    const config = await loadConfig(cwd);
    expect(config.enabledPlugins).toEqual({ 'my-plugin': true, 'other-plugin': false });
  });

  it('loads extraKnownMarketplaces from settings', async () => {
    writeJson(join(claudeProjectDir, 'settings.json'), {
      extraKnownMarketplaces: {
        'my-market': { source: { type: 'github', repo: 'org/plugins' } },
      },
    });
    const config = await loadConfig(cwd);
    expect(config.extraKnownMarketplaces).toEqual({
      'my-market': { source: { type: 'github', repo: 'org/plugins' } },
    });
  });

  it('ignores incompatible extraKnownMarketplaces from Claude-compatible settings', async () => {
    writeJson(join(claudeUserDir, 'settings.json'), {
      defaultTrustLevel: 'full',
      extraKnownMarketplaces: {
        'external-market': { source: { repo: 'org/plugins' } },
      },
    });

    const config = await loadConfig(cwd);

    expect(config.defaultTrustLevel).toBe('full');
    expect(config.extraKnownMarketplaces).toBeUndefined();
  });
});
