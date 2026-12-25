import { describe, expect, it } from 'vitest';

import { runShellCommand } from '../shell-exec.js';

/** A command that prints one variable, in the language of the shell the platform runs it with. */
const print = (name: string): string =>
  process.platform === 'win32' ? `echo %${name}%` : `printf %s "$${name}"`;

describe('runShellCommand', () => {
  it('adds the given variables to the command’s environment for the shell to expand', () => {
    expect(runShellCommand(print('CLAUDE_SKILL_DIR'), {}, { CLAUDE_SKILL_DIR: '/skills/a' })).toBe(
      '/skills/a',
    );
  });

  it('keeps the rest of the environment', () => {
    expect(
      runShellCommand(print('PATH'), { PATH: '/synthetic/bin' }, { CLAUDE_SKILL_DIR: '/x' }),
    ).toBe('/synthetic/bin');
  });
});
