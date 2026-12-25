import { afterEach, describe, expect, it, vi } from 'vitest';

import { scriptedSession } from '@robota-sdk/agent-framework/testing';

import { openFileInEditor } from '../../editor/index.js';
import { spawnInherited } from '../../shell/spawn-inherited.js';
import { createKeybindingsCommandModule } from '../keybindings-command-module.js';

import type { ITerminalHandoff } from '@robota-sdk/agent-interface/session';

vi.mock('../../shell/spawn-inherited.js', () => ({ spawnInherited: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
});

function handoff(enabled: boolean): ITerminalHandoff {
  return {
    canHandoffTerminal: enabled,
    runWithTerminal: async (operation) => operation(),
  };
}

describe('/keybindings command', () => {
  it('ensures and opens the exact capability-owned path', async () => {
    const ensureFile = vi.fn().mockResolvedValue('/tmp/keybindings.json');
    const openInEditor = vi.fn(async (_path: string, _cwd: string) => 0);
    const session = scriptedSession({
      turns: [{ text: 'unused' }],
      terminalHandoff: handoff(true),
      commandModules: [createKeybindingsCommandModule({ ensureFile }, openInEditor)],
    });
    try {
      const result = await session.command('keybindings', '');
      expect(result).toMatchObject({
        success: true,
        message: 'Opened keybindings: /tmp/keybindings.json',
        data: { path: '/tmp/keybindings.json' },
      });
      expect(ensureFile).toHaveBeenCalledTimes(1);
      expect(openInEditor).toHaveBeenCalledExactlyOnceWith('/tmp/keybindings.json', session.cwd);
    } finally {
      await session.dispose();
    }
  });

  it('opens the file on a Node host in the editor the user chose and gives back its exit code', async () => {
    vi.stubEnv('VISUAL', 'code -w');
    vi.mocked(spawnInherited).mockResolvedValueOnce(3);

    expect(await openFileInEditor('/tmp/keybindings.json', '/workspace')).toBe(3);
    expect(spawnInherited).toHaveBeenCalledExactlyOnceWith(
      'code',
      ['-w', '/tmp/keybindings.json'],
      '/workspace',
    );
  });

  it('says it cannot open an editor on a host that supplies none, without creating a file', async () => {
    const ensureFile = vi.fn().mockResolvedValue('/tmp/keybindings.json');
    const session = scriptedSession({
      turns: [{ text: 'unused' }],
      terminalHandoff: handoff(true),
      commandModules: [createKeybindingsCommandModule({ ensureFile })],
    });
    try {
      const result = await session.command('keybindings', '');
      expect(result?.success).toBe(false);
      expect(result?.message).toMatch(/unavailable/i);
      expect(ensureFile).not.toHaveBeenCalled();
    } finally {
      await session.dispose();
    }
  });

  it('reports an unavailable terminal without creating a file', async () => {
    const ensureFile = vi.fn().mockResolvedValue('/tmp/keybindings.json');
    const openInEditor = vi.fn(async (_path: string, _cwd: string) => 0);
    const session = scriptedSession({
      turns: [{ text: 'unused' }],
      terminalHandoff: handoff(false),
      commandModules: [createKeybindingsCommandModule({ ensureFile }, openInEditor)],
    });
    try {
      const result = await session.command('keybindings', '');
      expect(result?.success).toBe(false);
      expect(result?.message).toMatch(/unavailable/i);
      expect(ensureFile).not.toHaveBeenCalled();
      expect(openInEditor).not.toHaveBeenCalled();
    } finally {
      await session.dispose();
    }
  });
});
