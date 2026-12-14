import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeCanonicalTempDir } from '../../testing/canonical-temp-dir.js';
import { createNodeHostSettingsSource } from '../../config/node-host-settings-source.js';
import { InteractiveSession } from '../interactive-session.js';
import { createNodeHostContributionSourcesFixture } from '../../testing/contribution-source-fixture.js';
import { createTrustedProjectAccessFixture } from '../../testing/trusted-project-state-fixture.js';
import { createRestrictedWorkspaceProjectAccess } from '../../workspace-trust/index.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type { ICommandHostContext, ICommandModule } from '../../command-api/index.js';

const testHost = createTestFrameworkHost();

/** The routing the product's `/skills <name>` command performs. */
const skillsModule = {
  name: 'skills-test',
  systemCommands: [
    {
      name: 'skills',
      description: 'run a skill',
      modelInvocable: true,
      // Lets a typed `/<skill>` route here, as the product's `/skills` command does.
      semanticRole: 'skillActivation',
      execute: async (context: ICommandHostContext, args: string) =>
        (await context.executeSkillCommandByName(args, '', {
          invocationSource: context.getCommandInvocationSource(),
          displayInput: `/${args}`,
          rawInput: `/${args}`,
        })) ?? { success: false, message: 'unknown skill' },
    },
  ],
} as unknown as ICommandModule;

const reloadModule = {
  name: 'reload-test',
  systemCommands: [
    {
      name: 'reload-plugins',
      description: 'Refresh installed plugin commands and skills',
      modelInvocable: false,
      execute: async () => ({
        success: true,
        message: 'Reloaded',
        data: { pluginRegistryReloaded: true },
      }),
    },
  ],
} as unknown as ICommandModule;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = makeCanonicalTempDir('agent-plugin-skill-');
  roots.push(root);
  return root;
}

function writeSkill(dir: string, name: string, body: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'SKILL.md'),
    ['---', `name: ${name}`, `description: ${name} skill`, '---', body].join('\n'),
  );
}

/**
 * A plugins folder holding a plugin with a skill, `tidy`, and a command, `lint`. `name` defaults to
 * `helper`; the skill says which plugin it came from.
 */
function installHelperPlugin(base: string, name = 'helper'): string {
  const pluginsDir = join(base, 'plugins');
  const pluginDir = join(pluginsDir, 'cache', 'local', name, '1.0.0');
  mkdirSync(join(pluginDir, '.claude-plugin'), { recursive: true });
  writeFileSync(
    join(pluginDir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name, version: '1.0.0', description: name }),
  );
  writeSkill(
    join(pluginDir, 'skills', 'tidy'),
    'tidy',
    `Tidy from ${name}. Read \${CLAUDE_PLUGIN_ROOT}/notes.md`,
  );
  mkdirSync(join(pluginDir, 'commands'), { recursive: true });
  writeFileSync(join(pluginDir, 'commands', 'lint.md'), '---\ndescription: Lint\n---\nLint it.');
  return pluginsDir;
}

async function sessionWith(options: {
  cwd: string;
  home: string;
  pluginsDir: string;
  projectPluginsDir?: string;
  enabledPlugins?: Record<string, boolean>;
  bare?: boolean;
  untrusted?: boolean;
}): Promise<{
  session: InteractiveSession;
  run: ReturnType<typeof vi.fn>;
  settingsPath: string;
}> {
  const settingsPath = join(options.home, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: options.enabledPlugins ?? {} }));
  const run = vi.fn().mockResolvedValue('done');
  const session = new InteractiveSession({
    model: 'test-model',
    host: testHost,
    session: {
      getCwd: () => options.cwd,
      run,
      abort: vi.fn(),
      assertInputAllowed: vi.fn(),
      getConversationSnapshot(
        this: Pick<import('@robota-sdk/agent-session').Session, 'getSessionId' | 'getHistory'>,
      ) {
        return { id: this.getSessionId(), cwd: '/workspace', messages: this.getHistory() };
      },
      getHistory: () => [],
      getContextState: () => ({ usedPercentage: 1, usedTokens: 1, maxTokens: 1000 }),
      injectMessage: vi.fn(),
      getSessionId: () => 'session-1',
      getModelId: () => 'm',
      getProviderId: () => 'p',
      getPermissionMode: () => 'default',
      getEventService: () => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }),
      getSystemMessage: () => '# system',
      getToolSchemas: () => [],
    } as never,
    cwd: options.cwd,
    contributionSources: createNodeHostContributionSourcesFixture(options.cwd),
    skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' as const }],
    projectAccess:
      options.untrusted === true
        ? createRestrictedWorkspaceProjectAccess('untrusted', options.cwd)
        : await createTrustedProjectAccessFixture(options.cwd),
    commandModules: [skillsModule, reloadModule],
    pluginDirectories: {
      user: options.pluginsDir,
      ...(options.projectPluginsDir !== undefined ? { project: options.projectPluginsDir } : {}),
    },
    userSettingsSources: [createNodeHostSettingsSource('user', settingsPath)],
    ...(options.bare === true ? { bare: true } : {}),
  });
  return { session, run, settingsPath };
}

describe('a bundle plugin skill', () => {
  it('refreshes the model catalogue in a real session and retains it during later prompt changes', async () => {
    const home = tempRoot();
    const cwd = tempRoot();
    const settingsPath = join(home, 'settings.json');
    writeFileSync(settingsPath, '{}');
    vi.stubEnv('HOME', home);
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider: createScriptedProvider([]).provider,
      contributionSources: createNodeHostContributionSourcesFixture(cwd),
      projectAccess: await createTrustedProjectAccessFixture(cwd),
      commandModules: [skillsModule, reloadModule],
      pluginDirectories: { user: join(home, 'plugins') },
      userSettingsSources: [createNodeHostSettingsSource('user', settingsPath)],
    });
    try {
      await session.whenInitialized();
      expect(session.getSession().getSystemMessage()).not.toContain('tidy skill');
      installHelperPlugin(home);
      await session.executeCommand('reload-plugins', '', 'user');
      expect(session.getSession().getSystemMessage()).toContain('tidy skill');
      session.applyPersona('concise');
      expect(session.getSession().getSystemMessage()).toContain('tidy skill');
      writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: { helper: false } }));
      await session.executeCommand('reload-plugins', '', 'user');
      expect(session.getSession().getSystemMessage()).not.toContain('tidy skill');
      session.applyPersona('helpful');
      expect(session.getSession().getSystemMessage()).not.toContain('tidy skill');
    } finally {
      await session.shutdown();
      vi.unstubAllEnvs();
    }
  });

  it('reloads installed and disabled skills in the same session, including model calls', async () => {
    const home = tempRoot();
    const pluginsDir = join(home, 'plugins');
    const { session, run, settingsPath } = await sessionWith({ cwd: tempRoot(), home, pluginsDir });
    expect(session.listSkills()).toEqual([]);
    expect(await session.executeModelCommand('reload-plugins', '')).toBeNull();
    installHelperPlugin(home);
    await session.executeCommand('reload-plugins', '', 'user');
    expect(session.listSkills().some((skill) => skill.name === 'tidy')).toBe(true);
    const enabled = await session.executeCommand('tidy', '', 'user');
    expect(enabled?.success).toBe(true);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const modelRun = await session.executeSkillCommandByName('tidy', '', {
      invocationSource: 'model',
    });
    expect(modelRun?.success).toBe(true);
    expect(String(modelRun?.data?.['prompt'])).toContain('Tidy from helper.');
    const commandRun = await session.executeSkillCommandByName('helper:lint', '', {
      invocationSource: 'model',
    });
    expect(String(commandRun?.data?.['prompt'])).toContain('Lint it.');
    writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: { helper: false } }));
    await session.executeCommand('reload-plugins', '', 'user');
    expect(session.listSkills()).toEqual([]);
    const disabled = await session.executeCommand('tidy', '', 'user');
    expect(disabled).toBeNull();
    expect(
      await session.executeSkillCommandByName('helper:lint', '', { invocationSource: 'model' }),
    ).toBeNull();
    expect(
      await session.executeSkillCommandByName('tidy', '', { invocationSource: 'model' }),
    ).toBeNull();
    expect(run).toHaveBeenCalledOnce();
  });

  it('clears plugin skills on reload when the settings file becomes unparseable', async () => {
    const home = tempRoot();
    const { session, settingsPath } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
    });
    expect(session.listSkills().length).toBeGreaterThan(0);
    writeFileSync(settingsPath, '{');
    await session.executeCommand('reload-plugins', '', 'user');
    expect(session.listSkills()).toEqual([]);
  });

  it('runs when the user types it', async () => {
    const home = tempRoot();
    const { session, run } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
    });

    const result = await session.executeCommand('tidy', '', 'user');

    expect(result).not.toBeNull();
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(String(run.mock.calls[0]?.[0])).toContain('Tidy from helper.');
  });

  it('runs as `/<plugin>:<command>` when it is a plugin command', async () => {
    const home = tempRoot();
    const { session, run } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
    });

    await session.executeCommand('helper:lint', '', 'user');

    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(String(run.mock.calls[0]?.[0])).toContain('Lint it.');
  });

  it('runs when the model activates it', async () => {
    const home = tempRoot();
    const { session } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
    });

    const result = await session.executeSkillCommandByName('tidy', '', {
      invocationSource: 'model',
      displayInput: '/tidy',
      rawInput: '/tidy',
    });

    expect(result).toMatchObject({ success: true });
  });

  it('is listed with the session’s skills', async () => {
    const home = tempRoot();
    const { session } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
    });

    expect(session.listSkills().map((skill) => skill.name)).toContain('tidy');
  });

  it('is not reachable once its plugin is disabled', async () => {
    const home = tempRoot();
    const { session } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
      enabledPlugins: { helper: false },
    });

    expect(await session.executeCommand('tidy', '', 'user')).toBeNull();
  });

  it('is not loaded by a bare session', async () => {
    const home = tempRoot();
    const { session } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
      bare: true,
    });

    expect(await session.executeCommand('tidy', '', 'user')).toBeNull();
  });

  it('gives way to the session’s own skill of the same name', async () => {
    const home = tempRoot();
    const cwd = tempRoot();
    writeSkill(join(cwd, '.agents', 'skills', 'tidy'), 'tidy', 'Tidy from the project.');
    const { session, run } = await sessionWith({
      cwd,
      home,
      pluginsDir: installHelperPlugin(home),
    });

    await session.executeCommand('tidy', '', 'user');

    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(String(run.mock.calls[0]?.[0])).toContain('Tidy from the project.');
  });

  it('is not loaded from an untrusted workspace’s project plugins', async () => {
    const home = tempRoot();
    const cwd = tempRoot();
    const { session } = await sessionWith({
      cwd,
      home,
      pluginsDir: join(home, 'no-user-plugins'),
      projectPluginsDir: installHelperPlugin(join(cwd, '.agent')),
      untrusted: true,
    });

    expect(await session.executeCommand('tidy', '', 'user')).toBeNull();
    expect(
      await session.executeSkillCommandByName('tidy', '', {
        invocationSource: 'model',
        displayInput: '/tidy',
        rawInput: '/tidy',
      }),
    ).toBeNull();
    expect(session.listSkills().map((skill) => skill.name)).not.toContain('tidy');
  });

  it('is loaded from a trusted workspace’s project plugins', async () => {
    const home = tempRoot();
    const cwd = tempRoot();
    const { session } = await sessionWith({
      cwd,
      home,
      pluginsDir: join(home, 'no-user-plugins'),
      projectPluginsDir: installHelperPlugin(join(cwd, '.agent')),
    });

    expect(session.listSkills().map((skill) => skill.name)).toContain('tidy');
  });

  it('keeps the set it loaded when built, even if the settings file breaks before first use', async () => {
    const home = tempRoot();
    const { session, settingsPath } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
      enabledPlugins: { helper: false },
    });

    // A file that stops parsing reads as "nothing disabled"; it must not re-enable the plugin.
    writeFileSync(settingsPath, '{ "enabledPlugins": { "helper": false }, }');

    expect(await session.executeCommand('tidy', '', 'user')).toBeNull();
    expect(
      await session.executeSkillCommandByName('tidy', '', {
        invocationSource: 'model',
        displayInput: '/tidy',
        rawInput: '/tidy',
      }),
    ).toBeNull();
  });

  it('does not pick up a plugin enabled after the session was built', async () => {
    const home = tempRoot();
    const { session, settingsPath } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: installHelperPlugin(home),
      enabledPlugins: { helper: false },
    });

    writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: { helper: true } }));

    expect(await session.executeCommand('tidy', '', 'user')).toBeNull();
  });

  it('comes from the first plugin that names it when two do', async () => {
    const home = tempRoot();
    const cwd = tempRoot();
    const { session, run } = await sessionWith({
      cwd,
      home,
      pluginsDir: installHelperPlugin(home, 'user-helper'),
      projectPluginsDir: installHelperPlugin(join(cwd, '.agent'), 'project-helper'),
    });

    expect(session.listSkills().filter((skill) => skill.name === 'tidy')).toHaveLength(1);
    await session.executeCommand('tidy', '', 'user');
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(String(run.mock.calls[0]?.[0])).toContain('Tidy from project-helper.');
  });

  it('reads ${CLAUDE_PLUGIN_ROOT} as its plugin folder', async () => {
    const home = tempRoot();
    const pluginsDir = installHelperPlugin(home);
    const { session, run } = await sessionWith({ cwd: tempRoot(), home, pluginsDir });

    await session.executeCommand('tidy', '', 'user');

    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(String(run.mock.calls[0]?.[0])).toContain(
      `Read ${join(pluginsDir, 'cache', 'local', 'helper', '1.0.0')}/notes.md`,
    );
  });

  it('is not loaded from a project plugin folder outside the trusted workspace', async () => {
    const home = tempRoot();
    const { session } = await sessionWith({
      cwd: tempRoot(),
      home,
      pluginsDir: join(home, 'no-user-plugins'),
      projectPluginsDir: installHelperPlugin(tempRoot()),
    });

    expect(session.listSkills().map((skill) => skill.name)).not.toContain('tidy');
  });
});
