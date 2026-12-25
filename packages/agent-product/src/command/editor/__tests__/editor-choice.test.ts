/** Which program `/editor` opens: the one its caller names, else the one the environment names. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { spawnInherited } from '../../shell/spawn-inherited.js';
import { executeEditorCommand } from '../editor-command.js';

vi.mock('../../shell/spawn-inherited.js', () => ({ spawnInherited: vi.fn(async () => 1) }));

const hostWithTerminal = {
  canHandoffTerminal: () => true,
  runWithTerminal: async (run: () => Promise<unknown>) => run(),
  getCwd: () => '/workspace',
} as never;

const buffer = expect.stringMatching(/message\.md$/);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(spawnInherited).mockClear();
});

describe('the editor /editor opens', () => {
  it('is the one its caller names, whatever its path holds and the environment says', async () => {
    vi.stubEnv('VISUAL', 'code -w');

    await executeEditorCommand(hostWithTerminal, '', undefined, {
      command: 'C:\\Program Files\\Editor\\ed.exe',
      args: ['--wait'],
    });

    expect(spawnInherited).toHaveBeenCalledExactlyOnceWith(
      'C:\\Program Files\\Editor\\ed.exe',
      ['--wait', buffer],
      '/workspace',
    );
  });

  it.each([
    ['$VISUAL before $EDITOR', { VISUAL: 'code -w', EDITOR: 'nano' }, 'code', ['-w', buffer]],
    ['$EDITOR when $VISUAL is blank', { VISUAL: ' ', EDITOR: 'nano' }, 'nano', [buffer]],
    ['vi when neither is set', { VISUAL: undefined, EDITOR: undefined }, 'vi', [buffer]],
  ])('is otherwise %s', async (_rule, env, command, args) => {
    vi.stubEnv('VISUAL', env.VISUAL);
    vi.stubEnv('EDITOR', env.EDITOR);

    await executeEditorCommand(hostWithTerminal, '');

    expect(spawnInherited).toHaveBeenCalledExactlyOnceWith(command, args, '/workspace');
  });
});
