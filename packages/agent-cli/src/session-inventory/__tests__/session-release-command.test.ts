/**
 * `session release` removes a session's writer marker: on its own only one whose holder has ended,
 * with `--force` also one whose holder cannot be checked from this machine, only at a terminal and
 * after the user's yes, and never one whose holder runs here.
 *
 * Every marker is a real file: one held through the testing entry stands in for a process that runs,
 * one left there for a process that ended, and a record naming another host for another machine.
 */

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { holdProcessMarker, leaveProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { HeldTerminal } from '../../__tests__/helpers/held-terminal.js';
import { openSecureTerminal } from '../../secure/secure-terminal.js';
import { runSessionReleaseCommand } from '../session-release-command.js';

import type { ISessionReleaseCommandOptions } from '../session-release-command.js';

/** A pid no test process has: a marker's record names it for messages only. */
const OTHER_PID = 4242;
const ANOTHER_MACHINE = { pid: OTHER_PID, hostname: 'another-host', bootId: 'another-boot' };

const roots: string[] = [];
const heldElsewhere: { abandon(): void }[] = [];
afterEach(() => {
  for (const held of heldElsewhere.splice(0)) held.abandon();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function claimsDirectory(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'session-release-')));
  roots.push(root);
  return join(root, 'sessions', 'claims');
}

/** Holds the writer marker of `id` as another process that runs on this machine holds it. */
function holdAsAnotherProcess(directory: string, id: string): string {
  const held = holdProcessMarker(directory, id, { pid: OTHER_PID });
  heldElsewhere.push(held);
  return held.path;
}

async function release(
  argv: readonly string[],
  directory: string,
  extra: Partial<ISessionReleaseCommandOptions> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await runSessionReleaseCommand(argv, {
    cliName: 'robota',
    locations: [{ label: 'your session store', directory }],
    isTTY: false,
    write: (text) => out.push(text),
    writeError: (text) => err.push(text),
    ...extra,
  });
  return { exitCode, stdout: out.join(''), stderr: err.join('') };
}

describe('session release', () => {
  it('says there is nothing to release when no marker stands', async () => {
    const result = await release(['sess_none'], claimsDirectory());

    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toContain('Session sess_none has no writer marker');
  });

  it('removes a marker whose holder has ended, without --force and without asking', async () => {
    const directory = claimsDirectory();
    const marker = leaveProcessMarker(directory, 'sess_crashed', { pid: OTHER_PID });
    const confirm = vi.fn(async () => true);

    const result = await release(['sess_crashed'], directory, { confirm });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Released session sess_crashed in your session store: its writer (pid ${OTHER_PID}`,
    );
    expect(result.stdout).toContain('had ended');
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(marker)).toBe(false);
  });

  it.each([false, true])('preserves a replacement from another machine after the initial look (force %s)', async (force) => {
    const [project, user] = [claimsDirectory(), claimsDirectory()];
    leaveProcessMarker(project, 'sess_both');
    const replacement = leaveProcessMarker(user, 'sess_both');
    const confirm = vi.fn(async () => true);
    const result = await release(force ? ['sess_both', '--force'] : ['sess_both'], project, {
      locations: [
        { label: "this project's session store", directory: project },
        { label: 'your session store', directory: user },
      ],
      isTTY: true,
      confirm,
      write: (line) => {
        // Both locations were inspected before the first release was reported.
        if (!line.includes("this project's session store")) return;
        rmSync(replacement);
        leaveProcessMarker(user, 'sess_both', ANOTHER_MACHINE);
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('may be open on another machine (another-host)');
    expect(result.stderr).toContain('robota session release sess_both --force');
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(replacement)).toBe(true);
  });

  it('keeps a marker whose holder runs on this machine, naming the process to stop', async () => {
    const directory = claimsDirectory();
    const marker = holdAsAnotherProcess(directory, 'sess_open');

    const result = await release(['sess_open'], directory);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `Session sess_open in your session store is open in another process (pid ${OTHER_PID}`,
    );
    expect(result.stderr).toContain('that runs on this machine, so it cannot be released.');
    expect(result.stderr).toContain('stop that process');
    // Forcing would not help, so the command is not offered.
    expect(result.stderr).not.toContain('--force');
    expect(existsSync(marker)).toBe(true);
  });

  it('refuses --force for a holder that runs on this machine, plainly and without asking', async () => {
    const directory = claimsDirectory();
    const marker = holdAsAnotherProcess(directory, 'sess_open');
    const confirm = vi.fn(async () => true);

    // No terminal is needed to be told no: nothing would be asked.
    for (const isTTY of [true, false]) {
      const result = await release(['sess_open', '--force'], directory, { isTTY, confirm });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`(pid ${OTHER_PID}`);
      expect(result.stderr).toContain('so it cannot be released, with --force either.');
      expect(result.stdout).toBe('');
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(marker)).toBe(true);
  });

  it('refuses to release the session a store in this process has open, which goes on saving', async () => {
    const directory = claimsDirectory();
    const store = new NodeSessionStore(join(directory, '..'), { sealing: 'plain' });
    const claim = store.claim('sess_mine', { fresh: true });
    try {
      const result = await release(['sess_mine', '--force'], directory, {
        isTTY: true,
        confirm: async () => true,
      });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`(pid ${process.pid}`);
      expect(claim.holdsWriter?.()).toBe(true);
    } finally {
      claim.release();
    }
  });

  it('keeps a marker of another machine without --force, naming the machine and the --force command', async () => {
    const directory = claimsDirectory();
    const marker = leaveProcessMarker(directory, 'sess_there', ANOTHER_MACHINE);

    const result = await release(['sess_there'], directory);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'Session sess_there in your session store may be open on another machine (another-host), which this one cannot check.',
    );
    expect(result.stderr).toContain('robota session release sess_there --force');
    expect(existsSync(marker)).toBe(true);
  });

  it('refuses --force for a marker of another machine without a terminal, and keeps it', async () => {
    const directory = claimsDirectory();
    const marker = leaveProcessMarker(directory, 'sess_there', ANOTHER_MACHINE);
    const confirm = vi.fn(async () => true);

    const result = await release(['sess_there', '--force'], directory, { isTTY: false, confirm });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('needs an interactive terminal and your confirmation');
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(marker)).toBe(true);
  });

  it('removes a marker of another machine with --force only after the user says yes at the terminal', async () => {
    const directory = claimsDirectory();
    const marker = leaveProcessMarker(directory, 'sess_there', ANOTHER_MACHINE);
    const questions: string[] = [];

    const declined = await release(['sess_there', '--force'], directory, {
      isTTY: true,
      confirm: async (question) => {
        questions.push(question);
        return false;
      },
    });
    expect(declined.exitCode).toBe(1);
    expect(declined.stderr).toContain('was not released');
    expect(existsSync(marker)).toBe(true);
    expect(questions[0]).toContain('may be open on another machine (another-host)');
    expect(questions[0]).toContain('go on working after the release');
    expect(questions[0]).toContain('Stop them first');

    const accepted = await release(['sess_there', '--force'], directory, {
      isTTY: true,
      confirm: async () => true,
    });
    expect(accepted.exitCode).toBe(0);
    expect(accepted.stdout).toContain('Released session sess_there in your session store.');
    expect(existsSync(marker)).toBe(false);
  });

  it('names the machine of a marker whole, with the control sequences of its name written out', async () => {
    const directory = claimsDirectory();
    const machine = { ...ANOTHER_MACHINE, hostname: 'box\u001b[2K\nTrust it?\u001b]52;c;aGk=' };
    leaveProcessMarker(directory, 'sess_there', machine);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    onTestFinished(() => stderr.mockRestore());
    const said =
      'may be open on another machine (box<U+001B>[2K<U+000A>Trust it?<U+001B>]52;c;aGk=), which this one cannot check.';

    // With the command's own writer, as the CLI runs it.
    await release(['sess_there'], directory, { writeError: undefined });
    expect(stderr.mock.calls.join('')).toContain(said);

    const confirm = vi.fn(async (_question: string) => false);
    await release(['sess_there', '--force'], directory, { isTTY: true, confirm });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(said));
  });

  it('ends at a question nobody answers, and leaves the marker of the other store', async () => {
    const [project, user] = [claimsDirectory(), claimsDirectory()];
    const asked = leaveProcessMarker(project, 'sess_both', ANOTHER_MACHINE);
    const ended = leaveProcessMarker(user, 'sess_both', { pid: OTHER_PID });
    const locations = [
      { label: "this project's session store", directory: project },
      { label: 'your session store', directory: user },
    ] as const;
    const left = await release(['sess_both', '--force'], project, {
      locations,
      isTTY: true,
      confirm: async () => undefined,
    });

    expect(left).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        "The question was not answered. Session sess_both in this project's session store was not " +
        'released, and nothing was done after that.\n',
    });
    expect([existsSync(asked), existsSync(ended)]).toEqual([true, true]);

    // A no is about the store it was asked for, and the other marker is released.
    await release(['sess_both', '--force'], project, {
      locations,
      isTTY: true,
      confirm: async () => false,
    });
    expect([existsSync(asked), existsSync(ended)]).toEqual([true, false]);
  });

  it('keeps the marker at a Ctrl-C typed at the terminal, and releases it at a yes typed there', async () => {
    const directory = claimsDirectory();
    const marker = leaveProcessMarker(directory, 'sess_there', ANOTHER_MACHINE);
    const typed = async (keys: string) => {
      const terminal = new HeldTerminal({ tty: true });
      const run = release(['sess_there', '--force'], directory, {
        isTTY: undefined,
        // The console of this process, whose streams a test can hold on every platform.
        openTerminal: () => openSecureTerminal({ platform: 'win32' }),
      });
      await terminal.shows('Remove the writer marker? [y/N] ', run);
      terminal.types(keys);
      return run;
    };

    expect(await typed('ye\u0003')).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'The question was not answered. Session sess_there in your session store was not released, ' +
        'and nothing was done after that.\n',
    });
    expect(existsSync(marker)).toBe(true);

    expect(await typed('yes\r')).toEqual({
      exitCode: 0,
      stdout: 'Released session sess_there in your session store.\n',
      stderr: '',
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('releases by force a marker it cannot read, as an earlier version left one', async () => {
    const directory = claimsDirectory();
    mkdirSync(directory, { recursive: true });
    const marker = join(directory, 'sess_old.owner');
    writeFileSync(
      marker,
      JSON.stringify({ pid: OTHER_PID, startTime: 'Mon Jan  1 00:00:00 2026' }),
    );

    const unforced = await release(['sess_old'], directory);
    expect(unforced.exitCode).toBe(1);
    expect(unforced.stderr).toContain(
      'may be open on another machine, which this one cannot check',
    );
    expect(existsSync(marker)).toBe(true);

    const forced = await release(['sess_old', '--force'], directory, {
      isTTY: true,
      confirm: async () => true,
    });
    expect(forced.exitCode).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('removes nothing that is not a marker file, and says where it stands', async () => {
    const directory = claimsDirectory();
    const planted = join(directory, 'sess_planted.owner');
    mkdirSync(planted, { recursive: true });

    const result = await release(['sess_planted', '--force'], directory, {
      isTTY: true,
      confirm: async () => true,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('was not released');
    expect(result.stderr).toContain(directory);
    expect(existsSync(planted)).toBe(true);
  });

  it('refuses an id that is not one path component, and unknown flags', async () => {
    const directory = claimsDirectory();
    expect((await release(['../escape'], directory)).exitCode).toBe(1);
    expect((await release(['sess_a', '--yes'], directory)).exitCode).toBe(1);
    expect((await release([], directory)).stderr).toContain(
      'Usage: robota session release <session-id> [--force]',
    );
  });
});
