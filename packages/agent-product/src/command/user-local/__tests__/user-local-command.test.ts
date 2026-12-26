import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NodeFileSystemAsync } from '@robota-sdk/agent-framework/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeUserLocalCommand, executeUserLocalDirectCommand } from '../user-local-command.js';
import { createUserLocalCommandModule } from '../user-local-command-module.js';

const tempRoots: string[] = [];
const fsAsync = new NodeFileSystemAsync();

async function createTempRoot(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmpdir(), name));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe('user-local command', () => {
  it('answers that it is unavailable when the host supplies no file system', async () => {
    const workspace = await createTempRoot('agent-test-user-local-no-files-');
    const storageRoot = path.join(workspace, 'state');

    const direct = await executeUserLocalDirectCommand({
      cwd: workspace,
      storageRoot,
      argv: ['memory', 'set', 'view-preference', 'last-panel', 'background'],
    });
    expect(direct).toMatchObject({ success: false });
    expect(direct.message).toMatch(/unavailable on this host/);

    const slash = createUserLocalCommandModule(storageRoot).systemCommands?.[0];
    expect(slash).toBeDefined();
    for (const args of ['storage list', 'memory list', 'memory set view-preference k v']) {
      const result = await slash!.execute({ getCwd: () => workspace } as never, args);
      expect(result).toMatchObject({ success: false });
      expect(result.message).toMatch(/unavailable on this host/);
    }
    // Listed, even though it cannot run: the command's own answer is what tells the user why.
    expect(
      createUserLocalCommandModule(storageRoot).commandSources?.[0]?.getCommands(),
    ).toHaveLength(1);
    // Nothing was written through any other file system.
    await expect(fs.stat(storageRoot)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not advertise a specific product from the neutral command entry', async () => {
    const module = createUserLocalCommandModule(
      await createTempRoot('agent-test-selected-storage-'),
    );
    expect(module.commandSources?.[0]?.getCommands()[0]?.description).not.toMatch(
      /ConversationAgent/i,
    );
  });

  it('fails closed when a direct caller omits the storage root', async () => {
    const workspace = await createTempRoot('agent-test-user-local-missing-root-');
    const repo = path.join(workspace, 'repo');
    await fs.mkdir(repo);

    const result = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      argv: ['storage', 'list'],
    } as never);
    expect(result).toMatchObject({ success: false });
    expect(result.message).toContain('userLocalStorageRoot is required');
  });

  it('uses the explicit root for slash commands', async () => {
    const workspace = await createTempRoot('agent-test-user-local-slash-root-');
    const repo = path.join(workspace, 'repo');
    const selectedRoot = path.join(workspace, 'selected', '.fixture-state');
    await fs.mkdir(repo);
    vi.stubEnv('HOME', path.join(workspace, 'ambient-home'));

    const directResult = await executeUserLocalCommand(
      { getCwd: () => repo } as never,
      'storage list --format=json',
      selectedRoot,
      fsAsync,
    );
    expect(directResult.success).toBe(true);
    expect(JSON.parse(directResult.message)).toMatchObject({ root: selectedRoot });

    const slashCommand = createUserLocalCommandModule(selectedRoot, fsAsync).systemCommands?.[0];
    expect(slashCommand).toBeDefined();
    const result = await slashCommand!.execute(
      { getCwd: () => repo } as never,
      'storage list --format=json',
    );
    expect(result.success).toBe(true);
    expect(JSON.parse(result.message)).toMatchObject({ root: selectedRoot });
  });

  it('prints storage inspection JSON without provider configuration', async () => {
    const workspace = await createTempRoot('agent-test-user-local-command-');
    const repo = path.join(workspace, 'repo');
    const home = path.join(workspace, 'home');
    await fs.mkdir(repo);
    await fs.mkdir(home);
    vi.stubEnv('HOME', path.join(workspace, 'ambient-home'));

    const result = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['storage', 'list'],
      format: 'json',
    });
    const parsed = JSON.parse(result.message) as {
      root: string;
      categories: readonly { category: string; mayExecuteCommands: boolean }[];
    };

    expect(result.success).toBe(true);
    expect(parsed.root).toBe(path.join(home, '.fixture-state'));
    expect(parsed.categories.map((item) => item.category)).toEqual([
      'preferences',
      'view-state',
      'memory-projections',
      'task-associations',
      'workflow-metadata',
      'inspection-index',
    ]);
    expect(parsed.categories.every((item) => item.mayExecuteCommands === false)).toBe(true);
  });

  it.each([
    ['no format', ['storage', 'list'], undefined, 'text'],
    ['the option alone', ['storage', 'list'], 'json', 'json'],
    ['an argument after the others', ['storage', 'list', '--format', 'json'], undefined, 'json'],
    ['an argument against the option', ['storage', 'list', '--format=text'], 'json', 'text'],
    ['two arguments', ['--format=text', 'storage', 'list', '--format', 'json'], undefined, 'json'],
    [
      'a summary spelled like it',
      ['storage', 'list', '--summary', '--format=json'],
      'text',
      'text',
    ],
  ] as const)(
    'reports the format its arguments ask for, given %s',
    async (_given, argv, format, expected) => {
      const workspace = await createTempRoot('agent-test-user-local-format-');

      const result = await executeUserLocalDirectCommand({
        cwd: path.join(workspace, 'repo'),
        fsAsync,
        storageRoot: path.join(workspace, '.fixture-state'),
        argv,
        format,
      });

      expect(result).toMatchObject({ success: true, format: expected });
      expect(result.message.startsWith('{')).toBe(expected === 'json');
    },
  );

  it('reports the format a failed run asked for, and text for one the command does not have', async () => {
    const workspace = await createTempRoot('agent-test-user-local-failed-format-');
    const run = (argv: readonly string[]) =>
      executeUserLocalDirectCommand({
        cwd: path.join(workspace, 'repo'),
        fsAsync,
        storageRoot: path.join(workspace, '.fixture-state'),
        argv,
      });

    expect(await run(['storage', 'remove', '--format=json'])).toMatchObject({
      success: false,
      format: 'json',
    });
    expect(
      await run(['memory', 'inspect', 'view-preference', 'absent', '--format=json']),
    ).toMatchObject({
      success: false,
      message: 'User-local memory item not found.',
      format: 'json',
    });
    expect(await run(['storage', 'list', '--format=yaml'])).toMatchObject({
      success: false,
      message: 'Unsupported user-local output format: yaml',
      format: 'text',
    });
  });

  it('reports the format asked for when a changed memory item is answered with a sentence', async () => {
    const workspace = await createTempRoot('agent-test-user-local-sentence-format-');
    const run = (argv: readonly string[]) =>
      executeUserLocalDirectCommand({
        cwd: path.join(workspace, 'repo'),
        fsAsync,
        storageRoot: path.join(workspace, '.fixture-state'),
        argv: ['memory', ...argv, '--format=json'],
        summary: 'Prefers compact output',
        source: 'user',
      });
    const item = ['view-preference', 'density'];

    expect(await run(['set', ...item, 'compact'])).toMatchObject({
      success: true,
      message: expect.stringMatching(/^Stored user-local memory item view-preference\/density at /),
      format: 'json',
    });
    expect(await run(['disable', ...item])).toMatchObject({
      success: true,
      message: 'Disabled user-local memory item view-preference/density',
      format: 'json',
    });
    expect(await run(['delete', ...item])).toMatchObject({
      success: true,
      message: 'Deleted user-local memory item view-preference/density',
      format: 'json',
    });
  });

  it('stores, lists, inspects, disables, and deletes user-local memory items', async () => {
    const workspace = await createTempRoot('agent-test-user-local-memory-command-');
    const repo = path.join(workspace, 'repo');
    const home = path.join(workspace, 'home');
    await fs.mkdir(repo);
    await fs.mkdir(home);
    vi.stubEnv('HOME', path.join(workspace, 'ambient-home'));

    const setResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'set', 'view-preference', 'last-panel', 'background'],
      summary: 'Open the background panel',
      source: 'user-input',
    });
    expect(setResult.success).toBe(true);
    expect(setResult.message).toContain('view-preference/last-panel');

    const listResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'list'],
      format: 'json',
    });
    const list = JSON.parse(listResult.message) as {
      items: readonly { category: string; key: string; enabled: boolean }[];
    };
    expect(listResult.success).toBe(true);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      category: 'view-preference',
      key: 'last-panel',
      enabled: true,
    });

    const inspectResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'inspect', 'view-preference', 'last-panel'],
      format: 'json',
    });
    const inspected = JSON.parse(inspectResult.message) as {
      commandExecutionEffect: string;
      displayNavigationRule: string;
    };
    expect(inspectResult.success).toBe(true);
    expect(inspected.commandExecutionEffect).toBe('none');
    expect(inspected.displayNavigationRule).toContain('display/navigation only');

    const disableResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'disable', 'view-preference', 'last-panel'],
    });
    expect(disableResult.success).toBe(true);

    const disabledInspectResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'inspect', 'view-preference', 'last-panel'],
      format: 'json',
    });
    const disabled = JSON.parse(disabledInspectResult.message) as { enabled: boolean };
    expect(disabled.enabled).toBe(false);

    const deleteResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'delete', 'view-preference', 'last-panel'],
    });
    expect(deleteResult.success).toBe(true);

    const missingResult = await executeUserLocalDirectCommand({
      cwd: repo,
      fsAsync,
      storageRoot: path.join(home, '.fixture-state'),
      argv: ['memory', 'inspect', 'view-preference', 'last-panel'],
      format: 'json',
    });
    expect(missingResult.success).toBe(false);
    expect(missingResult.message).toBe('User-local memory item not found.');
  });
});
