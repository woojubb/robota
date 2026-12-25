/**
 * Every git this package starts — the `/git` verbs, the workspace trust check, the remote read —
 * runs repository configuration (hooks, fsmonitor, credential helpers) and is found on `PATH`. In
 * secure mode it runs in its own session; in plain mode in this process's group.
 *
 * A stub `git` reports whether it leads a process group, so the session is observed, not assumed: the
 * leader of a session leads its group too, and a child started without one is in the group of whoever
 * started it.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { enableOwnChildSessions } from '@robota-sdk/agent-core/node';
import { resetChildSessionsForTesting } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createGitProcess } from '../git/node-git-process.js';
import { readNodeGitRemotes } from '../git/read-git-remotes.js';
import { createNodeWorkspaceIdentityResolver } from '../workspace-trust/node-host-workspace-trust.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

const POSIX = process.platform !== 'win32';
let bin: string;
let originalPath: string | undefined;

beforeEach(() => {
  bin = realpathSync(mkdtempSync(join(tmpdir(), 'git-stub-')));
  // Answers every invocation in the shape `git remote -v` prints. A group has the pid of its leader,
  // so there is one to signal under the stub's own pid only when the stub leads it.
  writeFileSync(
    join(bin, 'git'),
    '#!/bin/sh\nif kill -0 "-$$" 2>/dev/null; then role=leader; else role=member; fi\necho "origin $role (fetch)"\n',
  );
  chmodSync(join(bin, 'git'), 0o755);
  originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath ?? ''}`;
});

afterEach(() => {
  resetChildSessionsForTesting();
  process.env.PATH = originalPath;
  rmSync(bin, { recursive: true, force: true });
  vi.mocked(execFileSync).mockClear();
});

async function gitProcessRole(): Promise<string | undefined> {
  const outcome = await createGitProcess({ executable: join(bin, 'git') }).run(['status'], {
    cwd: bin,
  });
  if (outcome.kind !== 'exited') throw new Error(`git did not run: ${JSON.stringify(outcome)}`);
  return outcome.stdout.trim().split(/\s+/u)[1];
}

describe.skipIf(!POSIX)('git and the terminal session', () => {
  it('runs the /git verbs and the remote read in this process group in plain mode (guard)', async () => {
    expect(await gitProcessRole()).toBe('member');
    expect(await readNodeGitRemotes(bin)).toEqual(['member']);
  });

  it('runs the /git verbs in their own session in secure mode', async () => {
    enableOwnChildSessions();
    expect(await gitProcessRole()).toBe('leader');
  });

  it('runs the remote read in its own session in secure mode', async () => {
    enableOwnChildSessions();
    expect(await readNodeGitRemotes(bin)).toEqual(['leader']);
  });

  it('waits for the remotes of a git that takes its time, and tells a stopped read from an empty one', async () => {
    // Opening the pipe to write succeeds once the stub has opened it to read: git is running then.
    const gate = join(bin, 'gate');
    execFileSync('mkfifo', [gate]);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nread _ < '${gate}'\necho "origin url (fetch)"\n`);
    enableOwnChildSessions();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());

    const slow = readNodeGitRemotes(bin);
    const release = await open(gate, 'w');
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    await release.writeFile('go\n');
    await release.close();
    expect(await slow).toEqual(['url']);

    const stop = new AbortController();
    const stopped = readNodeGitRemotes(bin, stop.signal);
    const running = await open(gate, 'w');
    stop.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    await running.close();
  });

  it('runs the trust check git without a console window, and in its own session in secure mode', () => {
    const resolve = (): void => {
      try {
        createNodeWorkspaceIdentityResolver().resolve(bin);
      } catch {
        // the stub is not a repository; only the options git was started with matter here
      }
    };
    resolve();
    const plain = vi.mocked(execFileSync).mock.calls[0]?.[2];
    vi.mocked(execFileSync).mockClear();
    enableOwnChildSessions();
    resolve();
    const secure = vi.mocked(execFileSync).mock.calls[0]?.[2];

    // Hidden: a process without a console, as a background session on Windows is, opens one otherwise.
    const options = {
      cwd: bin,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    };
    expect(plain).toEqual(options);
    expect(secure).toEqual({ ...options, detached: true });
  });
});
