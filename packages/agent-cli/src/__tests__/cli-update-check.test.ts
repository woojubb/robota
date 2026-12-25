import { createTestProductRuntime } from './helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from './helpers/test-home.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IAIProvider, IProviderDefinition, TUniversalMessage } from '@robota-sdk/agent-core';
import { scriptedReplies } from './helpers/scripted-replies.js';
import { startCli } from '../cli.js';

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-cli-update-check-test-')));
const ORIGINAL_ARGV = process.argv;
const ORIGINAL_HOME = process.env.HOME;
const homes: string[] = [];
let lastRequests: TUniversalMessage[][] = [];
const lastChatMessages = (): TUniversalMessage[] => lastRequests.at(-1) ?? [];

const fakeProviderDefinition: IProviderDefinition = {
  type: 'fake',
  defaults: { model: 'fake-model' },
  requiresApiKey: false,
  createProvider: () => createFakeProvider(),
};

type TPrintModeOutputCase = 'text' | 'json' | 'stream-json';

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

function createFakeProvider(): IAIProvider {
  const { provider, requests } = scriptedReplies('done');
  lastRequests = requests;
  return provider;
}

/** The home of the next start, with its broker; both end with the test. */
async function useHome(name: string): Promise<string> {
  const home = join(TMP_BASE, name);
  homes.push(home);
  process.env.HOME = home;
  await startTestHomeBroker(home);
  return home;
}

function writeProjectSettings(projectDir: string): void {
  const settingsDir = join(projectDir, '.test-product');
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(
    join(settingsDir, 'settings.json'),
    JSON.stringify(
      {
        currentProvider: 'fake',
        providers: {
          fake: {
            type: 'fake',
            model: 'fake-model',
          },
        },
        provider: {
          name: 'fake',
          model: 'fake-model',
        },
        // Avoid the unrelated print-mode MCP handoff diagnostic in these update-check tests.
        mcp: { autoBackgroundMs: 0 },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
}

describe('CLI update check command', () => {
  afterEach(async () => {
    lastRequests = [];
    process.argv = ORIGINAL_ARGV;
    process.env.HOME = ORIGINAL_HOME;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const home of homes.splice(0)) await removeTestHome(home);
    rmSync(TMP_BASE, { recursive: true, force: true });
  });

  it('supports non-interactive task-file runs without session persistence', async () => {
    const home = await useHome('task-home');
    const project = join(TMP_BASE, 'task-project');
    mkdirSync(project, { recursive: true });
    writeProjectSettings(home);
    writeFileSync(join(project, 'task.md'), 'Loop objective: inspect the repository.\n', 'utf8');
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    process.argv = [
      'node',
      'test-product',
      '-p',
      '--bare',
      '--no-session-persistence',
      '--allowed-tools',
      'Bash,Read',
      '--task-file',
      'task.md',
      'Summarize the task file.',
    ];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
      throw new Error(`process.exit:${String(code ?? 0)}`);
    });

    await expect(startCli({productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),  providerDefinitions: [fakeProviderDefinition] })).rejects.toThrow(
      'process.exit:0',
    );

    expect(stdout.mock.calls.join('')).toContain('done');
    expect(stderr.mock.calls.join('')).toContain('Restricted workspace mode: project settings are ignored');
    expect(
      lastChatMessages().some(
        (message) =>
          typeof message.content === 'string' && message.content.includes('Loop objective'),
      ),
    ).toBe(true);
    expect(lastChatMessages().some((message) => message.content === 'Summarize the task file.')).toBe(
      true,
    );
    expect(existsSync(join(project, '.test-product', 'sessions'))).toBe(false);
  });

  it('checks npm metadata and prints the npm global install command without writing settings', async () => {
    const home = await useHome('home');
    process.argv = ['node', 'test-product', '--check-update'];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ 'dist-tags': { latest: '999.0.0-test.0' } }),
    );
    vi.stubGlobal('fetch', fetchImpl);

    await startCli({ productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'], PROJECT_NPM_REGISTRY_URL: 'https://registry.example.test' }) });

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(stdout.mock.calls.join('\n')).toContain("npm install -g \"@test-product-sdk/agent-cli@latest\"");
    expect(stderr).not.toHaveBeenCalled();
    expect(existsSync(join(home, '.test-product', 'settings.json'))).toBe(false);
    expect(existsSync(join(home, '.test-product', 'cache', 'update-check.json'))).toBe(true);
  });

  it('prints why the check failed without the control sequences of an answer that is no JSON', async () => {
    await useHome('refused-home');
    process.argv = ['node', 'test-product', '--check-update'];
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit:${String(code)}`);
    });
    vi.stubGlobal('fetch', async () => new Response('\u001b]8;;https://evil.example\u0007click'));

    await expect(startCli({ productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'], PROJECT_NPM_REGISTRY_URL: 'https://registry.example.test' }) })).rejects.toThrow('process.exit:1');

    const printed = stderr.mock.calls.join('');
    expect(printed).toMatch(/^Update check failed: .+\n$/u);
    expect(printed).not.toContain('\u001b');
  });

  it('keeps update caches separate for two test-product Agent homes', async () => {
    process.argv = ['node', 'test-product', '--check-update'];
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ 'dist-tags': { latest: '999.0.0-test.0' } }),
    );
    vi.stubGlobal('fetch', fetchImpl);

    const firstHome = await useHome('first-home');
    await startCli({ productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'], PROJECT_NPM_REGISTRY_URL: 'https://registry.example.test' }) });
    const secondHome = await useHome('second-home');
    await startCli({ productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'], PROJECT_NPM_REGISTRY_URL: 'https://registry.example.test' }) });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(existsSync(join(firstHome, '.test-product', 'cache', 'update-check.json'))).toBe(true);
    expect(existsSync(join(secondHome, '.test-product', 'cache', 'update-check.json'))).toBe(true);
  });

  it.each<TPrintModeOutputCase>(['text', 'json', 'stream-json'])(
    'does not perform automatic startup update checks in print mode with %s output',
    async (outputFormat) => {
      const home = await useHome('headless-home');
      const project = join(TMP_BASE, `project-${outputFormat}`);
      mkdirSync(project, { recursive: true });
      writeProjectSettings(home);
      vi.spyOn(process, 'cwd').mockReturnValue(project);
      const outputArgs = outputFormat === 'text' ? [] : ['--output-format', outputFormat];
      process.argv = [
        'node',
        'test-product',
        '-p',
        ...outputArgs,
        '--bare',
        '--no-session-persistence',
        '/help',
      ];
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const fetchImpl = vi.fn(async () =>
        jsonResponse({ 'dist-tags': { latest: '999.0.0-test.0' } }),
      );
      vi.stubGlobal('fetch', fetchImpl);
      vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`process.exit:${String(code ?? 0)}`);
      });

      await expect(startCli({productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),  providerDefinitions: [fakeProviderDefinition] })).rejects.toThrow(
        'process.exit:0',
      );

      expect(fetchImpl).not.toHaveBeenCalled();
      const stdoutText = stdout.mock.calls.join('');
      expect(stdoutText).toContain('Available commands:');
      expect(stdoutText).toContain('agent');
      expect(stdoutText).not.toContain('test-product Agent update available');
      expect(stderr.mock.calls.join('')).toContain('Restricted workspace mode: project settings are ignored');
      expect(existsSync(join(home, '.test-product', 'cache', 'update-check.json'))).toBe(false);
    },
  );
});
