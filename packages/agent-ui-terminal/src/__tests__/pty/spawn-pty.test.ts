/**
 * Self-test for the TUI-owned PTY harness.
 *
 * Drives a trivial process (no fixture needed) through `spawnPty` to pin the harness contract:
 * `waitFor` resolves on a printed marker, `submit` keeps Enter back until the text shows,
 * `expectExit` returns the real exit code, and `snapshot()`/`raw()` capture output. The
 * terminal-handoff suites (in agent-ui-terminal) are the
 * harness's real-world consumers; this guards the harness itself.
 *
 * The HOME-isolation contract: a PTY child must never receive the developer's real
 * `HOME`, or the suite silently depends on whatever is in that home directory.
 */
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { createIsolatedHome, createPtyEnv } from './isolated-home.js';
import { drawnInput, spawnPty } from './spawn-pty.js';

import type { IPtyRunSession } from './spawn-pty.js';

const PACKAGE_DIR = fileURLToPath(new URL('../../..', import.meta.url));
const sessions: IPtyRunSession[] = [];

/**
 * Reads the way the composer does, Enter joined with other text being a paste, and takes a while
 * before it first reads: whatever was sent by then reaches it as one chunk.
 */
const SLOW_LINE_READER = `
  const { stdin, stdout } = process;
  let typed = '';
  stdin.setRawMode(true);
  stdin.on('data', (chunk) => {
    const text = chunk.toString();
    if (text === '\\r') {
      stdout.write('SUBMITTED ' + typed + '\\n', () => process.exit(0));
      return;
    }
    typed += text;
    stdout.write((text.includes('\\r') ? 'PASTED ' : '> ' + typed) + '\\n');
  });
  stdout.write('READY\\n', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500));
`;

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

describe('spawnPty harness self-test', () => {
  it('waits for a marker and reports the real exit code', async () => {
    const session = spawnPty({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("MARKER_OK\\n"); setTimeout(() => process.exit(3), 50);'],
      cwd: PACKAGE_DIR,
      env: createPtyEnv(),
    });
    sessions.push(session);

    await session.waitFor('MARKER_OK');
    expect(session.snapshot()).toContain('MARKER_OK');
    expect(await session.expectExit()).toBe(3);
  });

  it('submits to a child that is slow to read, as text and then Enter', async () => {
    const session = spawnPty({
      command: process.execPath,
      args: ['-e', SLOW_LINE_READER],
      cwd: PACKAGE_DIR,
      env: createPtyEnv(),
    });
    sessions.push(session);

    await session.waitFor('READY');
    const submitted = await session.submit('hello', '> hello');
    await session.waitForSince(submitted, 'SUBMITTED hello');
    await session.expectExit();

    expect(session.snapshot()).not.toContain('PASTED');
  });
});

describe('drawnInput', () => {
  it('finds the text on the input line, also when it wraps or stands in a box', () => {
    expect(' > /help \n').toMatch(drawnInput('/help'));
    expect('>  hello\n').toMatch(drawnInput('hello'));
    expect(' > a long pro\n   mpt\n').toMatch(drawnInput('a long prompt'));
    expect('│ > hello█    │\n').toMatch(drawnInput('hello'));
  });

  it('is not satisfied by a menu row, by a part of the text or by a line still being written', () => {
    expect('│ > /help  Show available commands │\n').not.toMatch(drawnInput('/help'));
    expect(' > /hel\n').not.toMatch(drawnInput('/help'));
    expect(' > /help').not.toMatch(drawnInput('/help'));
  });

  it('refuses text whose end would not show', () => {
    expect(() => drawnInput('/status ')).toThrow('does not show');
  });
});

describe('PTY HOME isolation', () => {
  /** Ask the child to report the HOME it actually sees, so the assertion is on the child's view. */
  function spawnHomeReporter(env?: NodeJS.ProcessEnv): IPtyRunSession {
    const session = spawnPty({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("CHILD_HOME:[" + process.env.HOME + "]\\n")'],
      cwd: PACKAGE_DIR,
      ...(env ? { env } : {}),
    });
    sessions.push(session);
    return session;
  }

  function readReportedHome(snapshot: string): string {
    const match = /CHILD_HOME:\[([^\]]*)\]/.exec(snapshot);
    if (match?.[1] === undefined) throw new Error(`child never reported HOME:\n${snapshot}`);
    return match[1];
  }

  it('does not hand the real HOME to a child when no env is supplied', async () => {
    const realHome = process.env['HOME'];
    expect(
      realHome,
      'the test host must have a HOME for this assertion to mean anything',
    ).toBeTruthy();

    const session = spawnHomeReporter();
    await session.waitFor(/CHILD_HOME:\[[^\]]*\]/);
    await session.expectExit();

    const childHome = readReportedHome(session.snapshot());
    expect(childHome).not.toBe(realHome);
    expect(childHome.startsWith(tmpdir())).toBe(true);
  });

  it('hands the child the isolated HOME built by createPtyEnv', async () => {
    const env = createPtyEnv();
    const session = spawnHomeReporter(env);
    await session.waitFor(/CHILD_HOME:\[[^\]]*\]/);
    await session.expectExit();

    expect(readReportedHome(session.snapshot())).toBe(env['HOME']);
    expect(env['HOME']).not.toBe(process.env['HOME']);
  });

  it('creates an EMPTY home directory, so no user config can leak in', () => {
    const home = createIsolatedHome();
    expect(existsSync(home)).toBe(true);
    expect(readdirSync(home)).toEqual([]);
    expect(home).not.toBe(process.env['HOME']);
  });

  it('lets an override customize the env without reintroducing the real HOME', () => {
    const env = createPtyEnv({ EDITOR: 'sh /tmp/fake-editor.sh' });
    expect(env['EDITOR']).toBe('sh /tmp/fake-editor.sh');
    expect(env['TERM']).toBe('xterm-256color');
    expect(env['PATH']).toBe(process.env['PATH']);
    expect(env['HOME']).not.toBe(process.env['HOME']);
  });
});
