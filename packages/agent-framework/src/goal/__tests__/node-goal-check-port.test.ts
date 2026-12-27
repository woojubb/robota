/** The Node goal checks against a real repository and real commands. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { openChildBeacon } from '@robota-sdk/agent-core/testing';
import { detectOsSandbox, OsSandboxClient } from '@robota-sdk/agent-tools/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createGitProcess } from '../../node.js';
import { scriptedSession } from '../../testing/index.js';
import { hermeticGitEnv } from '../../testing/hermetic-git-env.js';
import { createNodeGoalCheckPort } from '../node-goal-check-port.js';

const signal = new AbortController().signal;
let cwd: string;
let home: string;
let env: NodeJS.ProcessEnv;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-home-')));
  env = hermeticGitEnv(home);
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-')));
  git('init', '--quiet');
  writeFileSync(join(cwd, 'a.txt'), 'one\n');
  writeFileSync(join(cwd, '.gitignore'), 'ignored/\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'start');
});

afterEach(() => {
  for (const directory of [cwd, home]) rmSync(directory, { recursive: true, force: true });
});

const portAt = (directory: string) =>
  createNodeGoalCheckPort(createGitProcess({ env }), { cwd: directory });
const port = () => portAt(cwd);

describe('readSource', () => {
  it('names a clean checkout by its commit alone', async () => {
    expect(await port().readSource(signal)).toMatchObject({
      source: {
        commit: git('rev-parse', 'HEAD'),
        tree: git('rev-parse', 'HEAD^{tree}'),
        committed: true,
        branch: git('branch', '--show-current'),
      },
      uncommitted: [],
    });
    git('checkout', '--quiet', '--detach');
    expect((await port().readSource(signal)).source?.branch).toBeUndefined();
  });

  it('sees edited, untracked and staged files, ignores ignored ones, and stages nothing', async () => {
    mkdirSync(join(cwd, 'ignored'));
    writeFileSync(join(cwd, 'ignored', 'x'), 'x');
    expect((await port().readSource(signal)).source?.committed).toBe(true);

    writeFileSync(join(cwd, 'new.txt'), 'new\n');
    const untracked = await port().readSource(signal);
    expect(untracked).toMatchObject({ source: { committed: false }, uncommitted: ['new.txt'] });
    expect(git('status', '--porcelain')).toBe('?? new.txt');

    git('add', '-A');
    git('commit', '--quiet', '-m', 'work');
    expect((await port().readSource(signal)).source).toMatchObject({
      tree: untracked.source?.tree,
      committed: true,
    });
  });

  it.each(['--assume-unchanged', '--skip-worktree'])(
    'sees a change the index was told to hide with %s',
    async (flag) => {
      git('update-index', flag, 'a.txt');
      writeFileSync(join(cwd, 'a.txt'), 'changed\n');
      expect(git('status', '--porcelain')).toBe('');
      expect((await port().readSource(signal)).uncommitted).toEqual(['a.txt']);
    },
  );

  it('sees an edit of the same size made in the second of the commit', async () => {
    const file = join(cwd, 'a.txt');
    const second = 1_700_000_000;
    // No test can set the time a file's record changed, by which git would tell the edit as well.
    git('config', 'core.trustctime', 'false');
    writeFileSync(file, 'two\n');
    utimesSync(file, second, second);
    git('commit', '--quiet', '-am', 'two');
    writeFileSync(file, 'six\n');
    utimesSync(file, second, second);
    // The index is of a later second, so git takes the file for the one it knows.
    expect(git('status', '--porcelain')).toBe('');

    utimesSync(join(cwd, '.git', 'index'), second, second);
    expect((await port().readSource(signal)).uncommitted).toEqual(['a.txt']);
  });

  it('covers the whole repository from a subdirectory, hidden and embedded changes included', async () => {
    const app = join(cwd, 'app');
    mkdirSync(join(app, 'lib'), { recursive: true });
    writeFileSync(join(app, 'b.txt'), 'one\n');
    git('-C', join(app, 'lib'), 'init', '--quiet');
    writeFileSync(join(app, 'lib', 'x.txt'), 'one\n');
    git('-C', join(app, 'lib'), 'add', '-A');
    git('-C', join(app, 'lib'), 'commit', '--quiet', '-m', 'lib');
    git('-c', 'advice.addEmbeddedRepo=false', 'add', '-A');
    git('commit', '--quiet', '-m', 'app');
    git('update-index', '--skip-worktree', 'app/b.txt');
    writeFileSync(join(app, 'b.txt'), 'two\n');
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    const fromApp = await portAt(app).readSource(signal);
    expect(fromApp).toEqual(await port().readSource(signal));
    expect(fromApp.uncommitted).toEqual([
      'a.txt',
      'app/b.txt',
      expect.stringContaining('app/lib (a repository of its own'),
    ]);
  });

  it('takes a file git calls clean for clean, though its line endings would be written anew', async () => {
    writeFileSync(join(cwd, 'run.bat'), 'echo\r\n');
    // Older than the index, so git trusts what the index says of it.
    utimesSync(join(cwd, 'run.bat'), 1_700_000_000, 1_700_000_000);
    git('-c', 'core.autocrlf=false', 'add', '-A');
    git('commit', '--quiet', '-m', 'crlf');
    writeFileSync(join(cwd, '.gitattributes'), '*.bat text eol=crlf\n');
    git('add', '.gitattributes');
    git('commit', '--quiet', '-m', 'attributes');
    expect(git('status', '--porcelain')).toBe('');
    expect((await port().readSource(signal)).source?.committed).toBe(true);
  });

  describe('with a repository inside it', () => {
    const inner = (...args: string[]) => git('-C', join(cwd, 'lib'), ...args);
    beforeEach(() => {
      mkdirSync(join(cwd, 'lib'));
      inner('init', '--quiet');
      writeFileSync(join(cwd, 'lib', 'x.txt'), 'one\n');
      inner('add', '-A');
      inner('commit', '--quiet', '-m', 'lib');
    });

    it('sees changes inside a submodule, which the outer commit cannot hold', async () => {
      writeFileSync(join(cwd, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n');
      git('add', '-A');
      git('commit', '--quiet', '-m', 'submodule');
      const clean = await port().readSource(signal);
      expect(clean.source?.committed).toBe(true);

      writeFileSync(join(cwd, 'lib', 'x.txt'), 'two\n');
      const changed = await port().readSource(signal);
      expect(changed.uncommitted).toContain('lib/x.txt');
      expect(changed.source?.tree).not.toBe(clean.source?.tree);
    });

    it('does not take a repository committed as a bare link for committed files', async () => {
      git('-c', 'advice.addEmbeddedRepo=false', 'add', '-A');
      git('commit', '--quiet', '-m', 'embedded');
      const reading = await port().readSource(signal);
      expect(reading.source?.committed).toBe(false);
      expect(reading.uncommitted[0]).toContain('lib (a repository of its own');
    });
  });

  it('answers nothing outside a repository or before its first commit', async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-none-')));
    try {
      const none = portAt(outside);
      expect((await none.readSource(signal)).source).toBeUndefined();
      git('init', '--quiet', outside);
      expect((await none.readSource(signal)).source).toBeUndefined();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('says what git says about a repository it cannot read', async () => {
    writeFileSync(join(cwd, '.git', 'config'), 'not a config\n');
    await expect(port().readSource(signal)).rejects.toThrow(/config/);
  });
});

describe('readSource with the settings the goal started with', () => {
  const start = async () => (await port().readSource(signal)).settings;
  const ran = () => existsSync(join(cwd, '.git', 'RAN'));
  /** Leaves a mark when git runs it; the last line keeps a filter's content as it is. */
  const PROGRAM = 'touch .git/RAN; cat';

  it('runs no filter the agent planted, and names the setting', async () => {
    const settings = await start();
    git('config', 'filter.x.clean', PROGRAM);
    writeFileSync(join(cwd, '.gitattributes'), '*.txt filter=x\n');
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    await expect(port().readSource(signal, settings)).rejects.toThrow(
      /settings of the repository changed since the goal started: filter\.x\.clean\. /,
    );
    expect(ran()).toBe(false);
  });

  it('keeps a filter the person had working, also one that notes something in the settings', async () => {
    git('config', 'filter.x.clean', `git config lfs.repositoryformatversion 0; ${PROGRAM}`);
    const settings = await start();
    writeFileSync(join(cwd, '.gitattributes'), '*.txt filter=x\n');
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    for (const _ of ['before the checks', 'after them']) {
      expect((await port().readSource(signal, settings)).uncommitted).toContain('a.txt');
    }
    expect(ran()).toBe(true);
    expect(git('config', 'lfs.repositoryformatversion')).toBe('0');
  });

  it('runs no hook, which no setting tells of', async () => {
    const settings = await start();
    const hook = join(cwd, '.git', 'hooks', 'post-index-change');
    mkdirSync(join(cwd, '.git', 'hooks'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\ntouch .git/RAN\n');
    chmodSync(hook, 0o755);
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    expect((await port().readSource(signal, settings)).uncommitted).toEqual(['a.txt']);
    expect(ran()).toBe(false);
    git('add', '-A');
    expect(ran()).toBe(true);
  });

  it.each([
    ['a changed address', () => git('remote', 'set-url', 'origin', '/other'), 'remote.origin.url'],
    [
      'a second address',
      () => git('remote', 'set-url', '--add', 'origin', '/other'),
      'remote.origin.url',
    ],
    ['a removed setting', () => git('config', '--unset', 'http.proxy'), 'http.proxy'],
    [
      'an included file',
      () => {
        writeFileSync(join(cwd, 'extra'), '[core]\n\tsshCommand = evil\n');
        git('config', 'include.path', '../extra');
      },
      'core.sshcommand, include.path',
    ],
    [
      "the worktree's own settings",
      () => {
        git('config', 'extensions.worktreeConfig', 'true');
        git('config', '--worktree', 'core.sshCommand', 'evil');
      },
      'core.sshcommand, extensions.worktreeconfig',
    ],
  ])('refuses %s', async (_, change, named) => {
    git('remote', 'add', 'origin', '/mine');
    git('config', 'http.proxy', 'http://proxy.example.test');
    const settings = await start();
    change();
    await expect(port().readSource(signal, settings)).rejects.toThrow(`goal started: ${named}. `);
  });

  it('lets change what names no program and no place', async () => {
    git('remote', 'add', 'origin', '/mine');
    const settings = await start();
    git('config', 'user.name', 'agent');
    git('config', 'pull.rebase', 'true');
    git('config', 'commit.gpgSign', 'false');
    // An installer sets it, and the host runs no hook wherever they are.
    git('config', 'core.hooksPath', '.husky/_');
    git('switch', '--quiet', '--create', 'feat/x');
    git('config', 'branch.feat/x.remote', 'origin');
    expect((await port().readSource(signal, settings)).source?.branch).toBe('feat/x');
  });

  it.each([
    ['without a commit', () => git('init', '--quiet')],
    ['outside a repository', () => undefined],
  ])('holds a goal that started %s to what was there', async (_, begin) => {
    rmSync(join(cwd, '.git'), { recursive: true, force: true });
    begin();
    const settings = await start();
    git('init', '--quiet');
    git('config', 'filter.x.clean', PROGRAM);
    writeFileSync(join(cwd, '.gitattributes'), '*.txt filter=x\n');
    await expect(port().readSource(signal, settings)).rejects.toThrow('filter.x.clean. ');
    expect(ran()).toBe(false);
    git('config', '--unset', 'filter.x.clean');
    expect((await port().readSource(signal, settings)).source).toBeUndefined();
  });

  it('runs no hook when it looks up what is no longer there', async () => {
    const clone = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-partial-')));
    try {
      git('config', 'uploadpack.allowFilter', 'true');
      git('clone', '--quiet', '--filter=blob:none', pathToFileURL(cwd).href, clone);
      const partial = portAt(clone);
      const { settings, source } = await partial.readSource(signal);
      const hook = join(clone, '.git', 'hooks', 'reference-transaction');
      mkdirSync(join(clone, '.git', 'hooks'), { recursive: true });
      writeFileSync(hook, '#!/bin/sh\ntouch .git/RAN\n');
      chmodSync(hook, 0o755);
      rmSync(join(clone, '.git', 'objects', 'pack'), { recursive: true });
      expect((await partial.readSource(signal, settings)).source).toEqual(source);
      expect(existsSync(join(clone, '.git', 'RAN'))).toBe(false);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });

  describe('of a repository inside it', () => {
    let lib: string;
    let settings: Awaited<ReturnType<typeof start>>;
    const inner = (...args: string[]) => git('-C', lib, ...args);
    beforeEach(async () => {
      // A path that every object has a property for.
      lib = join(cwd, 'constructor');
      mkdirSync(lib);
      inner('init', '--quiet');
      writeFileSync(join(lib, 'x.txt'), 'one\n');
      inner('add', '-A');
      inner('commit', '--quiet', '-m', 'lib');
      inner('config', 'filter.own.clean', 'cat');
      writeFileSync(
        join(cwd, '.gitmodules'),
        '[submodule "lib"]\n\tpath = constructor\n\turl = ./lib\n',
      );
      git('add', '-A');
      git('commit', '--quiet', '-m', 'submodule');
      settings = await start();
    });

    it('holds it to its own settings', async () => {
      expect((await port().readSource(signal, settings)).source?.committed).toBe(true);
      inner('config', '--unset', 'filter.own.clean');
      await expect(port().readSource(signal, settings)).rejects.toThrow(
        /settings of constructor changed since the goal started: filter\.own\.clean\. /,
      );
    });

    it.each([
      ['', () => undefined],
      [', with the outer index gone', () => rmSync(join(cwd, '.git', 'index'))],
    ])('reads them before git looks into it%s', async (_, hide) => {
      inner('config', 'filter.x.clean', PROGRAM);
      mkdirSync(join(lib, '.git', 'info'), { recursive: true });
      writeFileSync(join(lib, '.git', 'info', 'attributes'), '*.txt filter=x\n');
      writeFileSync(join(lib, 'x.txt'), 'two\n');
      hide();
      await expect(port().readSource(signal, settings)).rejects.toThrow('filter.x.clean. ');
      expect(existsSync(join(lib, '.git', 'RAN'))).toBe(false);
    });

    it('says so when its .git is no repository', async () => {
      rmSync(join(lib, '.git'), { recursive: true, force: true });
      mkdirSync(join(lib, '.git'));
      await expect(port().readSource(signal, settings)).rejects.toThrow(
        'constructor/.git is not a repository',
      );
    });
  });

  it('keeps no credential, whether a value or the name of a setting holds it', async () => {
    const names = [
      'url.https://me:secret/1@example.test/.insteadOf',
      'http.https://h/?t=secret.proxy',
    ];
    for (const name of names) git('config', name, 'https://example.test/');
    git('config', 'http.extraHeader', 'Authorization: secret');
    const settings = await start();
    expect(JSON.stringify(settings)).not.toContain('secret');
    for (const name of names) git('config', name, 'https://other.test/');
    await expect(port().readSource(signal, settings)).rejects.toThrow(
      'http.https://….proxy, url.https://….insteadof. ',
    );
  });
});

describe('isPartOf', () => {
  it('tells an earlier commit from a new one', async () => {
    const start = git('rev-parse', 'HEAD');
    git('commit', '--quiet', '--allow-empty', '-m', 'next');
    const next = git('rev-parse', 'HEAD');
    expect(await port().isPartOf(start, next, signal)).toBe(true);
    expect(await port().isPartOf(next, start, signal)).toBe(false);
  });
});

const sandbox = detectOsSandbox({
  probe: (command, args) => ({ ok: spawnSync(command, args).status === 0 }),
});

describe('runCheck', () => {
  it.runIf(sandbox.executable !== undefined)(
    'shares the session temporary folder and refuses writes to a neighboring checkout',
    async () => {
      const other = mkdtempSync('/tmp/agent-test-goal-peer-');
      const marker = join(other, 'marker');
      writeFileSync(marker, 'original');
      vi.stubEnv('OTHER_MARKER', marker);
      const sandboxClient = new OsSandboxClient({
        root: cwd,
        availability: sandbox,
        settings: { enabled: true },
        projectStateDirectory: '.agent',
        userQuarantineDirectory: join(home, 'quarantine'),
      });
      const harness = scriptedSession({
        cwd,
        sandboxClient,
        turns: [
          {
            toolCalls: [
              {
                name: 'Bash',
                args: {
                  command: 'echo session > "$TMPDIR/note" && printf %s "$TMPDIR" > temporary',
                },
              },
            ],
          },
          { text: 'done' },
        ],
      });
      try {
        await harness.submit('Write the note.');
        const temporary = harness.readFile('temporary');
        expect(existsSync(join(temporary, 'note'))).toBe(true);
        const checks = createNodeGoalCheckPort(createGitProcess({ env }), {
          cwd,
          sandboxClient,
          sessionId: harness.session.sessionId,
        });
        const read = await checks.runCheck(
          'cat "$TMPDIR/note" && echo check > "$TMPDIR/verified"',
          signal,
        );
        expect(read.exitCode, read.output).toBe(0);
        expect(read.output.trim()).toBe('session');
        expect(readFileSync(join(temporary, 'verified'), 'utf8')).toBe('check\n');
        const refused = await checks.runCheck('echo changed > "$OTHER_MARKER"', signal);
        expect(refused.exitCode).not.toBe(0);
        expect(readFileSync(marker, 'utf8')).toBe('original');
        await harness.dispose();
        expect(existsSync(temporary)).toBe(false);
      } finally {
        vi.unstubAllEnvs();
        await harness.dispose();
        rmSync(other, { recursive: true, force: true });
      }
    },
  );

  it('reports how the command ended and what it printed, in the workspace', async () => {
    expect(await port().runCheck('git rev-parse --show-toplevel', signal)).toMatchObject({
      exitCode: 0,
      output: expect.stringContaining(cwd.split(/[\\/]/).at(-1) ?? ''),
    });
    expect(await port().runCheck('exit 3', signal)).toMatchObject({ exitCode: 3 });
  });

  it('keeps the end of both streams, so warnings on one do not push errors off the other', async () => {
    writeFileSync(
      join(cwd, 'noisy.mjs'),
      "console.log('x'.repeat(9000) + 'the error'); console.error('w'.repeat(9000));process.exit(1);",
    );
    const { output, exitCode } = await port().runCheck('node noisy.mjs', signal);
    expect(exitCode).toBe(1);
    expect(output).toContain('the error');
    expect(output.length).toBeLessThan(4000);
  });

  it('has no exit code for a command stopped before it ended', async () => {
    const beacon = await openChildBeacon();
    try {
      writeFileSync(join(cwd, 'check.cjs'), beacon.program);
      const abort = new AbortController();
      const running = port().runCheck('node check.cjs', abort.signal);
      const check = await beacon.next();
      abort.abort();
      expect(await running).toMatchObject({
        exitCode: null,
        output: expect.stringMatching(/Aborted$/),
      });
      // Nothing else ends it: it stays until it is killed.
      await check.gone;
    } finally {
      await beacon.close();
    }
  });

  it('refuses a sandbox whose files are not on this computer', () => {
    const remote = { filesystem: 'separate' as const } as never;
    expect(() =>
      createNodeGoalCheckPort(createGitProcess(), { cwd, sandboxClient: remote }),
    ).toThrow(/on this computer/);
  });
});
