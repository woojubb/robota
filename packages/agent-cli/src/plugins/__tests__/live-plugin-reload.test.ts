import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import {
  createPluginCommandModule,
  createSkillsCommandModule,
} from '@robota-sdk/agent-product/command';
import { InteractiveSession } from '@robota-sdk/agent-framework';
import {
  createNodeHostContributionSource,
  createNodeHostSettingsSource,
} from '@robota-sdk/agent-framework/node';
import { describe, expect, it, vi } from 'vitest';

import { createDefaultPluginCommandAdapter } from '../default-plugin-command-adapter.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

describe('production plugin reload', () => {
  it('removes runnable skills and the model catalogue when the real adapter cannot parse settings', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-live-plugin-reload-')));
    vi.stubEnv('HOME', home);
    const pluginsDir = join(home, '.test-product', 'plugins');
    const pluginRoot = join(pluginsDir, 'cache', 'fixture', 'helper', '1.0.0');
    mkdirSync(join(pluginRoot, '.claude-plugin'), { recursive: true });
    writeFileSync(
      join(pluginRoot, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'helper', version: '1.0.0', description: 'fixture' }),
    );
    mkdirSync(join(pluginRoot, 'skills', 'tidy'), { recursive: true });
    writeFileSync(
      join(pluginRoot, 'skills', 'tidy', 'SKILL.md'),
      '---\nname: tidy\ndescription: tidy fixture\n---\nTidy.',
    );
    const settingsPath = join(home, '.test-product', 'settings.json');
    writeFileSync(settingsPath, '{}');
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd: home,
      provider: createScriptedProvider([]).provider,
      contributionSources: [createNodeHostContributionSource(home)],
      pluginDirectories: { user: pluginsDir },
      userSettingsSources: [createNodeHostSettingsSource('user', settingsPath)],
      commandModules: [
        createPluginCommandModule(),
        createSkillsCommandModule({
          contributionSources: [createNodeHostContributionSource(home)],
        }),
      ],
      commandHostAdapters: {
        plugin: createDefaultPluginCommandAdapter(
          home,
          createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
        ),
      },
    });
    try {
      await session.whenInitialized();
      expect(session.listSkills().some((skill) => skill.name === 'tidy')).toBe(true);
      expect(session.getSession().getSystemMessage()).toContain('tidy fixture');
      writeFileSync(settingsPath, '{');
      const result = await session.executeCommand('reload-plugins', '', 'user');
      expect(result?.success).toBe(false);
      expect(result?.message).toContain('not valid JSON');
      expect(session.listSkills()).toEqual([]);
      expect(session.getSession().getSystemMessage()).not.toContain('tidy fixture');
      expect(
        await session.executeSkillCommandByName('tidy', '', { invocationSource: 'model' }),
      ).toBeNull();
      expect(await session.executeCommand('tidy', '', 'user')).toBeNull();
    } finally {
      await session.shutdown();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
