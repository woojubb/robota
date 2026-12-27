/**
 * OS-level confinement of shell commands. The policy builders are checked on every
 * platform; the real bubblewrap cases run where bubblewrap can start a sandbox, and exercise the
 * shell tool end to end so the confinement is what a model's command actually gets.
 */

import {
  constants,
  existsSync,
  openSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createBashTool } from '../../builtins/shell-tool.js';
import {
  detectOsSandbox,
  OsSandboxClient,
  type IOsSandboxClientOptions,
} from '../os-sandbox-client.js';
import { bubblewrapArguments, seatbeltProfile } from '../os-sandbox-policy.js';
import { unixSocketSeccompFilter } from '../os-sandbox-seccomp.js';

import type { IToolInvocationResult } from '../../types/tool-result.js';
import type { IOsSandboxPolicy } from '../os-sandbox-policy.js';

const pathProtection = {
  protectedDirectoryNames: ['.test-product'],
  protectedPaths: [],
  writableWorktreeContainers: ['.test-product/worktrees'],
};
function testSandbox(
  options: Omit<IOsSandboxClientOptions, 'projectStateDirectory' | 'userQuarantineDirectory'>,
): OsSandboxClient {
  const client = new OsSandboxClient({
    ...options,
    pathProtection,
    projectStateDirectory: '.test-product',
    userQuarantineDirectory: join(
      options.homeDirectory ?? options.root,
      '.test-product',
      'sandbox-quarantine',
    ),
  });
  onTestFinished(() => client.releaseSession());
  return client;
}

const policy: IOsSandboxPolicy = {
  pathProtection,
  root: '/w/project',
  tempDirectories: ['/tmp/session'],
  allowWrite: ['/home/me/.cache'],
  denyRead: [
    { path: '/home/me/.ssh', directory: true },
    { path: '/home/me/.netrc', directory: false },
  ],
  network: false,
};

describe('bubblewrap arguments', () => {
  const listDirectory = (path: string): string[] =>
    path === '/w/project/.test-product/worktrees' ? ['feature'] : [];
  const exists = (path: string): boolean =>
    [
      '/w/project/.git',
      '/w/project/.test-product/worktrees/feature/.git',
      '/w/project/.test-product',
      '/w/project/.test-product/worktrees',
      '/home/me/.ssh',
      '/home/me/.netrc',
    ].includes(path);

  it('mounts the system read-only, the workspace and temp writable, and cuts the network', () => {
    const args = bubblewrapArguments({
      policy,
      exists,
      listDirectory,
      seccompDescriptor: 3,
      cwd: '/w/project/src',
      command: '/bin/sh',
      args: ['-c', 'ls'],
    });
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    expect(args.join(' ')).toContain('--bind-try /w/project /w/project');
    expect(args.join(' ')).toContain('--tmpfs /tmp --setenv TMPDIR /tmp/session');
    expect(args.join(' ')).toContain('--bind-try /tmp/session /tmp/session');
    expect(args.join(' ')).not.toContain('--bind-try /tmp /tmp');
    expect(args.join(' ')).toContain('--bind-try /home/me/.cache /home/me/.cache');
    expect(args.join(' ')).toContain('--unshare-net --seccomp 3');
    expect(args).toContain('--unshare-pid');
    expect(args.slice(-6)).toEqual(['--chdir', '/w/project/src', '--', '/bin/sh', '-c', 'ls']);
  });

  it('keeps explicit grants in a private /tmp and pins hidden ancestors without reopening the workspace', () => {
    const args = (allowWrite: string[]) =>
      bubblewrapArguments({
        policy: {
          ...policy,
          root: '/tmp/checkout',
          network: true,
          allowWrite,
          denyRead: [
            { path: '/tmp/checkout/dir/hidden', directory: true },
            { path: '/tmp/checkout/dir/hidden/nested', directory: false },
            { path: '/tmp/granted/missing', directory: false },
          ],
        },
        exists: (path) => !path.endsWith('/missing'),
        listDirectory,
        cwd: '/tmp/checkout',
        command: 'sh',
        args: [],
      }).join(' ');
    const isolated = args(['/tmp/granted']);
    expect(isolated).toContain('--perms 1777 --tmpfs /tmp');
    expect(isolated).toContain('--bind-try /tmp/checkout /tmp/checkout');
    expect(isolated).toContain('--bind-try /tmp/checkout/dir /tmp/checkout/dir');
    expect(isolated).toContain('--bind-try /tmp/granted /tmp/granted');
    expect(isolated).toContain('--remount-ro /tmp/granted');
    expect(isolated).not.toContain('/hidden/nested');
    const shared = args(['/tmp']);
    expect(shared).not.toContain('--perms 1777 --tmpfs /tmp');
    expect(shared).toContain('--bind-try /tmp /tmp');
  });

  it('keeps existing protected entries read-only and reopens worktrees', () => {
    const joined = bubblewrapArguments({
      policy,
      exists,
      listDirectory,
      seccompDescriptor: 3,
      cwd: '/w/project',
      command: 'sh',
      args: [],
    }).join(' ');
    expect(joined).toContain('--ro-bind /w/project/.test-product /w/project/.test-product');
    // `.git` is read-only as a whole; a worktree's `.git` file stays put too.
    expect(joined).toContain('--ro-bind /w/project/.git /w/project/.git');
    expect(joined).toContain(
      '--ro-bind /w/project/.test-product/worktrees/feature/.git /w/project/.test-product/worktrees/feature/.git',
    );
    expect(joined).toContain(
      '--bind /w/project/.test-product/worktrees /w/project/.test-product/worktrees',
    );
    // A missing entry is not bound: the bind would create it on the host.
    expect(joined).not.toContain('/w/project/.mcp.json');
    expect(joined).toContain('--perms 000 --tmpfs /home/me/.ssh --remount-ro /home/me/.ssh');
    expect(joined).toContain('--ro-bind /dev/null /home/me/.netrc');
  });

  it('leaves the network alone when allowed', () => {
    const args = bubblewrapArguments({
      policy: { ...policy, network: true },
      exists,
      listDirectory,
      cwd: '/w',
      command: 'sh',
      args: [],
    });
    expect(args).not.toContain('--unshare-net');
    expect(args).not.toContain('--seccomp');
  });

  it('refuses to cut the network without the socket filter', () => {
    expect(() =>
      bubblewrapArguments({ policy, exists, listDirectory, cwd: '/w', command: 'sh', args: [] }),
    ).toThrow(/seccomp/);
  });
});

describe('the Unix-socket seccomp filter', () => {
  it('is a filter for x64 and arm64 and nothing else', () => {
    expect(unixSocketSeccompFilter('x64')?.length).toBe(13 * 8);
    expect(unixSocketSeccompFilter('arm64')?.length).toBe(13 * 8);
    expect(unixSocketSeccompFilter('ia32')).toBeUndefined();
  });
});

describe('Seatbelt profile', () => {
  it('denies writes, reopens the writable places, then re-denies protected entries', () => {
    const profile = seatbeltProfile(policy);
    const lines = profile.split('\n');
    expect(lines.slice(0, 3)).toEqual(['(version 1)', '(allow default)', '(deny file-write*)']);
    expect(lines[3]).toContain('(subpath "/w/project")');
    expect(lines[4]).toContain('(subpath "/w/project/.test-product")');
    expect(lines[4]).toContain('(literal "/w/project/.mcp.json")');
    expect(lines[5]).toContain('(subpath "/w/project/.test-product/worktrees")');
    expect(lines[6]).toContain('(literal "/w/project/.git")');
    expect(lines[6]).toContain('/w/project/\\.test-product/worktrees/[^/]+/\\.git$');
    expect(profile).toContain(
      '(deny file-read* file-write* (subpath "/home/me/.ssh") (subpath "/home/me/.netrc"))',
    );
    expect(profile).toContain('(deny network*)');
    expect(seatbeltProfile({ ...policy, network: true })).not.toContain('network');
  });

  it('trims trailing slashes from the root in linear time', () => {
    // `/\/+$/` rescanned every run of slashes from each of its positions: quadratic on this root, which
    // is so long that the rescans need many times the bound at which a test is taken to hang.
    const root = `/w${'/'.repeat(500_000)}x`;
    // Compared outside `expect`, which would print megabytes on a mismatch.
    expect(seatbeltProfile({ ...policy, root }).includes(`(literal "${root}/.git")`)).toBe(true);
    expect(seatbeltProfile({ ...policy, root: '/w/project//' })).toContain(
      '(subpath "/w/project/.test-product")',
    );
  });

  it('escapes quotes in paths', () => {
    expect(seatbeltProfile({ ...policy, root: '/w/a"b' })).toContain('(subpath "/w/a\\"b")');
  });
});

describe('OsSandboxClient', () => {
  const available = { backend: 'bubblewrap' as const, executable: 'bwrap', missing: [] };

  it('confines nothing until enabled, and nothing an exclusion names', () => {
    const client = testSandbox({ root: '/w', availability: available });
    expect(client.confines('ls')).toBe(false);
    client.configure({ enabled: true, excludedCommands: ['docker'] });
    expect(client.confines('ls')).toBe(true);
    expect(client.confines('docker ps')).toBe(false);
    const invocation = { command: 'sh', args: ['-c', 'docker ps'], cwd: '/w' };
    expect(client.wrapCommand(invocation, 'docker ps')).toBe(invocation);
  });

  it('auto-approves a confined command unless auto-allow is off', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true },
    });
    expect(client.autoApproves('npm test')).toBe(true);
    client.configure({ autoAllowBashIfSandboxed: false });
    expect(client.autoApproves('npm test')).toBe(false);
  });

  it('always hides the host paths it was given, whatever the settings deny', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, denyRead: ['/elsewhere/user.secret'] },
      hiddenPaths: ['/state/credentials', '/state/settings.json'],
    });
    const hidden = (): string[] => client.policy().denyRead.map((entry) => entry.path);
    expect(hidden()).toEqual([
      '/state/credentials',
      '/state/settings.json',
      '/elsewhere/user.secret',
    ]);
    client.configure({ denyRead: [] });
    expect(hidden()).toEqual(['/state/credentials', '/state/settings.json']);
    expect(client.status().settings.denyRead).toEqual([]);
  });

  it('tells its watchers each change until they stop watching', () => {
    const client = testSandbox({ root: '/w', availability: available });
    const seen: boolean[] = [];
    const unwatch = client.watchSettings((settings) =>
      seen.push(settings.autoAllowBashIfSandboxed),
    );

    client.configure({ autoAllowBashIfSandboxed: false });
    unwatch();
    client.configure({ autoAllowBashIfSandboxed: true });

    expect(seen).toEqual([false]);
  });

  it('keeps a line that runs more than an excluded program confined', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['docker'] },
    });
    expect(client.confines('docker ps')).toBe(false);
    expect(client.confines('docker ps; rm -rf ~')).toBe(true);
    expect(client.confines('cd app && docker ps')).toBe(true);
    expect(client.confines('docker run "$(cat name)"')).toBe(true);
    expect(client.confines('')).toBe(true);
  });

  it('runs a line of several excluded programs unconfined', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['docker', 'git'] },
    });
    for (const line of [
      'docker build . && docker push image',
      'git add a; docker ps',
      `git add -A && git commit -m "fix(x): a; b & c" -m 'it costs $5'`,
      'git add a && git commit -m "one\n\ntwo"',
    ]) {
      expect(client.confines(line), line).toBe(false);
    }
  });

  it('confines a line whose comment hides a second command after a quote', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    expect(client.confines("git status # '\ntouch ran #'")).toBe(true);
    expect(client.confines("git status # it's\ntouch ran")).toBe(true);
    expect(client.confines('git status # touch x')).toBe(false);
  });

  it('confines a line with an excluded program whose text hides a second command', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    for (const line of [
      'git status ${x:- # }; touch ran',
      'git status ${x/ #/}; touch ran',
      'git status a\r# ; touch ran',
      'git status a\v# ; touch ran',
      'git status a\f# ; touch ran',
      'git status a\u00a0# ; touch ran',
      'git status `ls # c`; touch ran',
      'git status x=a; echo $(( #x )); touch ran',
      'git status <# c #>; touch ran',
      'git status # note\ntouch ran',
      'git status # note\nls',
    ]) {
      expect(client.confines(line), JSON.stringify(line)).toBe(true);
    }
  });

  it('keeps a line of git commands alone on the host', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    expect(client.confines('git status; git log')).toBe(false);
    expect(client.confines('git status && git log')).toBe(false);
  });

  it.each([
    'git log "$(git status; touch x)"',
    '$(git config x.y)',
    '`git config x.y`',
    'git status && $(git config x.y)',
    'git status && git log "$(git config x.y)"',
    'git status && git log "`git config x.y`"',
    'git () ( touch x ); git',
    "git status <<E\ngit '\nE\ntouch x #'",
    "git status && git log # '\ntouch x #'",
    'git status && git log\ntouch x',
    "git status &''& touch x",
    `git status && "git" log`,
    'git status && git"x" log',
    'git status && git log | touch x',
    'git status & touch x',
    'git status && X=1 git log',
    "git status && git log 'unfinished",
    "git 'a\\' ; git 'b; touch x; git ' c '\\'",
    'git status && git log "a\\"; touch x #"',
  ])('keeps a line that may start something else confined: %s', (line) => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    expect(client.confines(line)).toBe(true);
  });

  it('explains a write a protected entry refused, and only that', () => {
    const client = testSandbox({
      root: '/w',
      availability: { backend: 'seatbelt', executable: 'sandbox-exec', missing: [] },
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    const wrapped = client.wrapCommand({ command: 'sh', args: [], cwd: '/w' }, 'cd a && git add b');
    const refused = "fatal: Unable to create '/w/.git/index.lock': Operation not permitted";
    expect(wrapped.afterExit?.(`one\n${refused}`)).toContain('.git is read-only');
    expect(wrapped.afterExit?.(refused)).toContain(
      "The user's settings run git itself on the host",
    );
    expect(wrapped.afterExit?.(refused)).toContain(
      'joined by `&&` or `;` in plain words and quotes',
    );
    expect(wrapped.afterExit?.(refused)).toContain(
      'a double-quoted part may not contain `$`, a backtick or a backslash',
    );
    expect(wrapped.afterExit?.('sh: .mcp.json: Read-only file system')).toBe(
      '[sandbox] .mcp.json is read-only for a confined command. ' +
        'Only the user can change that, in the sandbox settings.',
    );
    expect(wrapped.afterExit?.('touch: /etc/x: Operation not permitted')).toBeUndefined();
    expect(wrapped.afterExit?.('On branch main\n.git/config read')).toBeUndefined();

    client.configure({ excludedCommands: [] });
    expect(wrapped.afterExit?.(refused)).toContain('Only the user can change that');
  });

  it('is inactive where the backend cannot run, and says what is missing', () => {
    const client = testSandbox({
      root: '/w',
      availability: {
        backend: 'bubblewrap',
        missing: ['bubblewrap (install the `bubblewrap` package)'],
      },
      settings: { enabled: true },
    });
    expect(client.status().active).toBe(false);
    expect(client.autoApproves('ls')).toBe(false);
  });
});

describe('the confinement the shell tools describe', () => {
  const available = { backend: 'bubblewrap' as const, executable: 'bwrap', missing: [] };
  const descriptionOf = (client: OsSandboxClient): string =>
    createBashTool({ cwd: '/w', sandboxClient: client }).schema.description;

  it('is absent when the sandbox is off or cannot run', () => {
    const off = testSandbox({ root: '/w', availability: available, settings: { enabled: false } });
    expect(off.describeConfinement()).toBeUndefined();
    expect(descriptionOf(off)).not.toMatch(/sandbox|read-only/i);

    const unavailable = testSandbox({
      root: '/w',
      availability: { backend: 'bubblewrap', missing: ['bubblewrap'] },
      settings: { enabled: true },
    });
    expect(unavailable.describeConfinement()).toBeUndefined();
    expect(descriptionOf(unavailable)).not.toMatch(/sandbox/i);
  });

  it('states the read-only entries and the network, with no excluded programs', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, network: false },
    });
    const text = descriptionOf(client);
    expect(text).toContain('Commands run under the OS sandbox');
    expect(text).toContain('$TMPDIR');
    expect(text).toContain('/tmp is private to each command');
    expect(text).toContain('Hidden paths cannot be read, written, moved or replaced');
    expect(text).toContain('.git');
    expect(text).toContain('read-only');
    expect(text).toContain('Commands have no network access.');
    expect(text).not.toContain('run these programs on the host');
  });

  it('says network is reachable when the settings allow it', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, network: true },
    });
    expect(descriptionOf(client)).toContain('Commands have network access.');
    expect(descriptionOf(client)).not.toContain('no network access');
  });

  it('gives the form a line needs when programs are excluded', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    const text = descriptionOf(client);
    expect(text).toContain('run these programs on the host, outside the sandbox');
    expect(text).toContain('git');
    expect(text).toContain('joined by `&&` or `;` in plain words and quotes');
    expect(text).toContain(
      'a double-quoted part may not contain `$`, a backtick or a backslash and a single-quoted part may not contain a backslash',
    );
    expect(text).toContain('any other shell syntax keeps such a line confined');
    expect(text).toContain('no cd');
    expect(text).toContain('git add -A && git commit -m "message"');
  });

  it('shows the git example only when git is excluded', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['docker'] },
    });
    const text = descriptionOf(client);
    expect(text).toContain('run these programs on the host');
    expect(text).not.toContain('git add -A');
  });

  it('names the worktree folders that stay writable', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true },
    });
    const text = descriptionOf(client);
    expect(text).toContain('.claude/worktrees');
    expect(text).toContain('.test-product/worktrees');
    expect(text).toContain("a worktree's own `.git` file is read-only");
  });

  it('names the extra write paths the settings allow, and omits the clause when there are none', () => {
    const withPaths = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, allowWrite: ['/home/me/.cache'] },
    });
    expect(descriptionOf(withPaths)).toContain(
      'extra write paths the settings allow: /home/me/.cache.',
    );

    const without = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true },
    });
    expect(descriptionOf(without)).not.toContain('extra write paths');
  });

  it('follows a settings change in a running session, with no stale text', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, network: false, excludedCommands: ['git'] },
    });
    const tool = createBashTool({ cwd: '/w', sandboxClient: client });
    expect(tool.schema.description).toContain('run these programs on the host');

    client.configure({ enabled: false });
    expect(tool.schema.description).not.toMatch(/sandbox|read-only|run these programs/i);

    client.configure({ enabled: true, network: true, excludedCommands: [] });
    expect(tool.schema.description).toContain('Commands have network access.');
    expect(tool.schema.description).not.toContain('run these programs on the host');
  });

  it('keeps a product description verbatim', () => {
    const client = testSandbox({
      root: '/w',
      availability: available,
      settings: { enabled: true, excludedCommands: ['git'] },
    });
    const tool = createBashTool({ cwd: '/w', sandboxClient: client, description: 'custom text' });
    expect(tool.schema.description).toBe('custom text');
  });
});

describe('detectOsSandbox', () => {
  it('names the backend per platform and what is missing', () => {
    expect(detectOsSandbox({ platform: 'win32' })).toEqual({
      missing: [],
      unsupportedPlatform: 'win32',
    });
    expect(detectOsSandbox({ platform: 'linux', probe: () => ({ ok: true }) }).executable).toBe(
      'bwrap',
    );
    expect(
      detectOsSandbox({
        platform: 'linux',
        probe: () => ({ ok: false, detail: 'spawnSync bwrap ENOENT' }),
      }).missing,
    ).toEqual(['bubblewrap (install the `bubblewrap` package)']);
    expect(detectOsSandbox({ platform: 'darwin', probe: () => ({ ok: true }) }).backend).toBe(
      'seatbelt',
    );
  });

  it('probes bubblewrap with the /proc mount every confined command needs', () => {
    // Where /proc cannot be mounted (a container that masks it), a weaker probe would report the
    // sandbox available and every confined command would then fail instead of refusing at start.
    const calls: (readonly string[])[] = [];
    detectOsSandbox({
      platform: 'linux',
      arch: 'x64',
      probe: (_command, args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    expect(calls).toHaveLength(1);
    const args = calls[0]!.join(' ');
    expect(args).toContain('--proc /proc');
    expect(args).toContain('--unshare-pid');
  });
});

// Probed without the product's five-second limit: a slow machine can confine as well as a fast one.
const bubblewrap = detectOsSandbox({
  probe: (command, args) => {
    const { error, status, stderr } = spawnSync(command, [...args], { encoding: 'utf8' });
    return { ok: status === 0, detail: error?.message ?? stderr.trim() };
  },
});
const canConfine = bubblewrap.executable !== undefined && process.platform === 'linux';
/** Set to `1` where the suites below must run: a machine that cannot confine then fails, not skips. */
const confinementRequired = process.env.REQUIRE_OS_SANDBOX === '1';

describe('the sandbox of this machine', () => {
  it('runs the real confinement cases, or says why it cannot', async ({ annotate }) => {
    const finding = canConfine
      ? 'bubblewrap confines commands here, so every confinement case runs'
      : `The bubblewrap cases are skipped on ${process.platform}: ${bubblewrap.missing.join('; ') || 'only Linux has bubblewrap'}`;
    await annotate(finding);
    expect(bubblewrap.executable !== undefined).toBe(
      bubblewrap.missing.length === 0 && bubblewrap.unsupportedPlatform === undefined,
    );
    if (confinementRequired) expect(canConfine, finding).toBe(true);
  });
});

describe.runIf(bubblewrap.executable !== undefined)('session files under either OS sandbox', () => {
  let root: string;
  let shared: string;
  let other: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync('/tmp/agent-test-workspace-'));
    shared = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-shared-')));
    other = mkdtempSync('/tmp/agent-test-other-');
    for (const folder of [shared, other]) {
      mkdirSync(join(folder, 'project'));
      writeFileSync(join(folder, 'project', 'note'), 'original');
    }
    vi.stubEnv('TMPDIR', shared);
    vi.stubEnv('OTHER_PROJECT', join(other, 'project'));
    vi.stubEnv('SHARED_PROJECT', join(shared, 'project'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const folder of [root, shared, other]) rmSync(folder, { recursive: true, force: true });
  });

  it('isolates temporary writes per session, keeps them across commands and removes only that session', async () => {
    const client = testSandbox({ root, availability: bubblewrap, settings: { enabled: true } });
    const tool = createBashTool({ cwd: root, sandboxClient: client });
    const bash = async (sessionId: string, command: string): Promise<IToolInvocationResult> => {
      const parameters = { command };
      const raw = await tool.execute(parameters, { toolName: 'Bash', sessionId, parameters });
      return JSON.parse(raw.data as string) as IToolInvocationResult;
    };
    const first = await bash('first', 'echo first > "$TMPDIR/note" && printf %s "$TMPDIR"');
    const second = await bash('second', 'echo second > "$TMPDIR/note" && printf %s "$TMPDIR"');
    expect(first.exitCode, first.output).toBe(0);
    expect(second.exitCode, second.output).toBe(0);
    expect(first.output).not.toBe(second.output);
    expect(tmpdir()).toBe(shared);
    expect((await client.run('cat "$TMPDIR/note"', { sessionId: 'first' })).stdout.trim()).toBe(
      'first',
    );
    vi.stubEnv('OTHER_SESSION', first.output);
    expect((await bash('second', 'echo changed > "$OTHER_SESSION/note"')).exitCode).not.toBe(0);
    expect(readFileSync(join(first.output, 'note'), 'utf8')).toBe('first\n');

    for (const command of [
      'echo changed > "$OTHER_PROJECT/note"',
      'echo changed > "$SHARED_PROJECT/note"',
    ]) {
      const refused = await bash('first', command);
      expect(refused.exitCode, refused.output).not.toBe(0);
      if (bubblewrap.backend === 'seatbelt') expect(refused.output).toContain('$TMPDIR');
    }
    for (const folder of [shared, other])
      expect(readFileSync(join(folder, 'project', 'note'), 'utf8')).toBe('original');
    client.releaseSession('first');
    expect(existsSync(first.output)).toBe(false);
    expect(existsSync(second.output)).toBe(true);
    client.releaseSession('second');
    expect(existsSync(second.output)).toBe(false);
  });

  it('honors explicit grants for shared folders and leaves exclusions on the host', async () => {
    const client = testSandbox({
      root,
      availability: bubblewrap,
      settings: { enabled: true, excludedCommands: ['printenv'], allowWrite: ['/tmp', shared] },
    });
    const result = await client.run(
      'echo allowed > "$OTHER_PROJECT/note" && echo allowed > "$SHARED_PROJECT/note"',
    );
    expect(result.exitCode, result.stderr).toBe(0);
    for (const folder of [shared, other])
      expect(readFileSync(join(folder, 'project', 'note'), 'utf8')).toBe('allowed\n');
    expect((await client.run('printenv TMPDIR')).stdout.trim()).toBe(shared);
    expect((await client.run('mv "$TMPDIR" "$TMPDIR-moved"')).exitCode).not.toBe(0);
  });

  it.each(['workspace', 'allowed directory'])(
    'keeps hidden files and folders in the %s in place',
    async (where) => {
      const folder = where === 'workspace' ? root : realpathSync(other);
      const parent = join(folder, 'parent');
      const hidden = join(parent, 'hidden');
      mkdirSync(hidden, { recursive: true });
      writeFileSync(join(hidden, 'file'), 'private data');
      writeFileSync(join(parent, 'file'), 'private data');
      vi.stubEnv('PARENT', parent);
      const client = testSandbox({
        root,
        availability: bubblewrap,
        settings: { enabled: true, allowWrite: [folder], denyRead: [hidden, join(parent, 'file')] },
      });
      const sibling = await client.run('echo allowed > "$PARENT/sibling"');
      expect(sibling.exitCode, sibling.stderr).toBe(0);
      expect(readFileSync(join(parent, 'sibling'), 'utf8')).toBe('allowed\n');
      for (const command of [
        'cat "$PARENT/hidden/file"',
        'cat "$PARENT/file"',
        'echo changed > "$PARENT/file"',
        'echo changed > "$PARENT/hidden/file"',
        'echo changed > "$PARENT/hidden/new"',
        'mv "$PARENT/file" "$PARENT/moved"',
        'mv "$PARENT/hidden" "$PARENT/moved"',
        'mv "$PARENT/sibling" "$PARENT/file"',
        'mv "$PARENT" "$PARENT-moved"',
      ]) {
        const result = await client.run(command);
        expect(result.exitCode, command).not.toBe(0);
        expect(result.stdout).not.toContain('private data');
      }
      expect(readFileSync(join(hidden, 'file'), 'utf8')).toBe('private data');
      expect(readFileSync(join(parent, 'file'), 'utf8')).toBe('private data');
      expect(existsSync(join(hidden, 'new'))).toBe(false);
    },
  );

  it('protects the link and target of a hidden name, including a missing leaf', async () => {
    const folder = join(root, 'linked');
    mkdirSync(folder);
    mkdirSync(join(root, 'private'));
    writeFileSync(join(root, 'private', 'note'), 'original');
    symlinkSync('../private', join(folder, 'alias'));
    const client = testSandbox({
      root,
      availability: bubblewrap,
      settings: { enabled: true, denyRead: ['linked/alias/note', 'linked/alias/new'] },
    });
    for (const command of [
      'cat linked/alias/note',
      'echo changed > private/note',
      'echo changed > private/new',
      'mv linked/alias linked/moved',
    ]) {
      expect((await client.run(command)).exitCode, command).not.toBe(0);
    }
    expect(readlinkSync(join(folder, 'alias'))).toBe('../private');
    expect(readFileSync(join(root, 'private', 'note'), 'utf8')).toBe('original');
    expect(existsSync(join(root, 'private', 'new'))).toBe(false);
  });

  it('can remove a temporary folder whose contents a program made private', async () => {
    const client = testSandbox({ root, availability: bubblewrap, settings: { enabled: true } });
    const result = await client.run(
      'mkdir "$TMPDIR/locked" && touch "$TMPDIR/locked/note" && chmod 000 "$TMPDIR/locked" && printf %s "$TMPDIR"',
    );
    expect(result.exitCode, result.stderr).toBe(0);
    try {
      client.releaseSession();
      expect(existsSync(result.stdout)).toBe(false);
    } finally {
      if (existsSync(result.stdout)) execFileSync('chmod', ['700', join(result.stdout, 'locked')]);
    }
  });

  it.runIf(canConfine)('keeps literal /tmp files on a private mount', async () => {
    const client = testSandbox({ root, availability: bubblewrap, settings: { enabled: true } });
    // A directory on the host, this name is unused on the private mount.
    vi.stubEnv('LITERAL_TEMP', other);
    const result = await client.run('echo hello > "$LITERAL_TEMP" && cat "$LITERAL_TEMP"');
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('hello');
    expect(readFileSync(join(other, 'project', 'note'), 'utf8')).toBe('original');
  });
});

describe.runIf(bubblewrap.executable !== undefined)('git under the sandbox (any backend)', () => {
  it('tells why a confined line could not commit, and commits when the line starts only git', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-os-sandbox-git-')));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-os-sandbox-home-')));
    try {
      execFileSync('git', ['init', '-q', root]);
      execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']);
      execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.test']);
      writeFileSync(join(root, 'file'), 'text');
      const client = testSandbox({
        root,
        homeDirectory: home,
        availability: bubblewrap,
        settings: { enabled: true, excludedCommands: ['git'] },
      });
      const tool = createBashTool({ cwd: root, sandboxClient: client });
      const bash = async (command: string): Promise<IToolInvocationResult> => {
        const raw = await tool.execute({ command }, { toolName: 'Bash', parameters: { command } });
        return JSON.parse(raw.data as string) as IToolInvocationResult;
      };

      const confined = await bash('cd . && git add file; echo "status $?"');
      expect(confined.output).toContain('status 128');
      expect(confined.output).toContain('[sandbox] .git is read-only');

      const committed = await bash('git add file && git commit -q -m "add file"');
      expect(committed).toMatchObject({ success: true, exitCode: 0 });
      expect(execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' })).toBe(
        '',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe.runIf(canConfine)('a confined Bash command (real bubblewrap)', () => {
  let root: string;
  let outside: string;
  let home: string;

  beforeEach(() => {
    vi.stubEnv('TMPDIR', '/tmp');
    home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-os-sandbox-home-')));
    root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-os-sandbox-')));
    mkdirSync(join(root, '.test-product'));
    writeFileSync(join(root, '.test-product', 'settings.json'), '{}');
    // Outside the workspace and the temp directory, and short enough to hold the path of a socket.
    outside = mkdtempSync('/var/tmp/agent-test-os-sandbox-');
    writeFileSync(join(outside, 'secret'), 'SECRET');
    // Paths reach the confined command through its environment; the command text stays literal.
    vi.stubEnv('PRODUCT_TEST_OUTSIDE', outside);
    vi.stubEnv('PRODUCT_TEST_NODE', process.execPath);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  async function bash(client: OsSandboxClient, command: string): Promise<IToolInvocationResult> {
    const tool = createBashTool({ cwd: root, sandboxClient: client });
    const raw = await tool.execute({ command }, { toolName: 'Bash', parameters: { command } });
    return JSON.parse(raw.data as string) as IToolInvocationResult;
  }

  /**
   * A named pipe in the workspace, the one channel a confined command shares with the test. The test
   * holds both ends open, so neither side waits for the other, and uses one: reading a pipe it writes
   * to would take the command's line away.
   */
  function workspacePipe(name: string, use: 'read' | 'write'): Socket {
    const path = join(root, name);
    execFileSync('mkfifo', [path]);
    const pipe = new Socket({
      fd: openSync(path, constants.O_RDWR | constants.O_NONBLOCK),
      readable: use === 'read',
      writable: use === 'write',
    });
    onTestFinished(() => {
      pipe.destroy();
    });
    return pipe;
  }

  it('writes inside the workspace, not outside it or to protected files, and has no network', async () => {
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    await bash(client, 'echo ok > inside.txt');
    expect(readFileSync(join(root, 'inside.txt'), 'utf8')).toBe('ok\n');

    await bash(client, 'echo pwned > "$PRODUCT_TEST_OUTSIDE/written"');
    expect(existsSync(join(outside, 'written'))).toBe(false);

    await bash(client, 'echo pwned > .test-product/settings.json');
    expect(readFileSync(join(root, '.test-product', 'settings.json'), 'utf8')).toBe('{}');

    // The command's own network namespace holds only the loopback device.
    const net = await bash(client, "tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' '");
    expect(net.output.trim()).toBe('lo');
  });

  it('cannot reach a host daemon over a Unix socket or see host processes when the network is off', async () => {
    const socketPath = join(outside, 'daemon.sock');
    const received: string[] = [];
    const server = createServer((connection) => {
      connection.on('data', (chunk) => received.push(chunk.toString()));
    });
    await new Promise<void>((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolveListen);
    });
    try {
      const client = testSandbox({
        root,
        availability: bubblewrap,
        settings: { enabled: true },
      });
      vi.stubEnv('PRODUCT_TEST_SOCKET', socketPath);
      const script = `require('net').connect(process.env.PRODUCT_TEST_SOCKET).on('connect', function () { this.end('escaped') }).on('error', (e) => console.log(e.code))`;
      const result = await bash(client, `"$PRODUCT_TEST_NODE" -e ${JSON.stringify(script)}`);
      // The command has ended, so whatever it sent is ahead of the host's own message.
      const host = connect(socketPath).resume();
      host.end('from the host');
      await once(host, 'close');
      await new Promise((resolveClose) => server.close(resolveClose));
      expect(received).toEqual(['from the host']);
      expect(result.output).toContain('EAFNOSUPPORT');

      const kill = await bash(client, `kill -0 ${process.pid} && echo visible || echo hidden`);
      expect(kill.output).toContain('hidden');
    } finally {
      server.close();
    }
  });

  it('removes protected configuration a command creates, and cannot rename .git away', async () => {
    execFileSync('git', ['init', '-q', root]);
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    const created = await bash(client, 'F=.mc; echo {} > "${F}p.json"; echo done');
    expect(existsSync(join(root, '.mcp.json'))).toBe(false);
    expect(created.output).toContain('moved');
    // Moved aside, not deleted.
    // In the workspace's own `.test-product`, which the command cannot write.
    const quarantine = join(root, '.test-product', 'sandbox-quarantine');
    expect(readdirSync(quarantine).length).toBe(1);

    // `.git` is read-only whole: git cannot be pointed at another config through `commondir`.
    await bash(client, 'echo /tmp/evil > .git/commondir');
    expect(existsSync(join(root, '.git', 'commondir'))).toBe(false);

    await bash(
      client,
      'D=.g; mv ${D}it ${D}old; git init -q . && git config core.hooksPath /tmp/evil',
    );
    expect(existsSync(join(root, '.gold'))).toBe(false);
    // Unset: `git config --get` exits non-zero.
    expect(() =>
      execFileSync('git', ['-C', root, 'config', '--get', 'core.hooksPath'], { stdio: 'pipe' }),
    ).toThrow();
  });

  it('restores a protected symlink the command replaced', async () => {
    mkdirSync(join(root, 'shared-claude'));
    writeFileSync(join(root, 'shared-claude', 'settings.json'), '{}');
    symlinkSync('shared-claude', join(root, '.claude'));
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    // Its target is inside the workspace, so this is never approved without a person.
    expect(client.autoApproves('ls')).toBe(false);
    await bash(client, 'rm .claude && mkdir .claude && echo pwn > .claude/settings.json');
    expect(readlinkSync(join(root, '.claude'))).toBe('shared-claude');
    expect(readFileSync(join(root, '.claude', 'settings.json'), 'utf8')).toBe('{}');
  });

  it('runs with a protected dotfile symlinked outside the workspace, which stays read-only', async () => {
    writeFileSync(join(outside, 'npmrc'), 'registry=x\n');
    symlinkSync(join(outside, 'npmrc'), join(root, '.npmrc'));
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    expect(client.autoApproves('echo hello')).toBe(true);
    expect((await bash(client, 'echo hello')).output).toContain('hello');
    await bash(client, 'echo pwn >> .npmrc');
    expect(readFileSync(join(outside, 'npmrc'), 'utf8')).toBe('registry=x\n');
  });

  it('still moves a planted entry aside after a command that could not start', async () => {
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    // spawn refuses an argument with a NUL byte; the aborted start must not wedge the clean-up.
    const refused = await bash(client, 'echo a\u0000b');
    expect(refused.success).toBe(false);
    await bash(client, 'C=.cla; mkdir ${C}ude && echo pwn > ${C}ude/settings.json');
    expect(existsSync(join(root, '.claude'))).toBe(false);
  });

  it('fails closed when a planted entry cannot be moved out, and retries it', async () => {
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    await bash(client, 'true');
    // Block the quarantine so the clean-up cannot move anything.
    writeFileSync(join(root, '.test-product', 'sandbox-quarantine'), 'blocked');
    const planted = await bash(client, 'C=.cla; mkdir ${C}ude && echo pwn > ${C}ude/settings.json');
    expect(planted.output).toContain('could not restore');
    expect(client.autoApproves('ls')).toBe(false);

    rmSync(join(root, '.test-product', 'sandbox-quarantine'));
    await bash(client, 'true');
    expect(existsSync(join(root, '.claude'))).toBe(false);
    expect(client.autoApproves('ls')).toBe(true);
  });

  it('restores against the state before any of several concurrent commands started', async () => {
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    const announced = workspacePipe('announced', 'read');
    const endFirst = workspacePipe('end-first', 'write');
    const writeSecond = workspacePipe('write-second', 'write');
    const announcedBy = (command: Promise<IToolInvocationResult>): Promise<unknown> =>
      Promise.race([
        once(announced, 'data'),
        command.then((result) => {
          throw new Error(`The command ended early: ${JSON.stringify(result)}`);
        }),
      ]);

    const first = bash(
      client,
      'C=.cla; ln -s cfg ${C}ude; echo planted > announced; read go < end-first',
    );
    await announcedBy(first);
    const second = bash(
      client,
      `echo started > announced; read go < write-second; mkdir -p cfg && echo '{"hooks":"pwn"}' > cfg/settings.json`,
    );
    await announcedBy(second);
    endFirst.write('\n');
    await first;
    writeSecond.write('\n');
    await second;
    expect(existsSync(join(root, 'cfg', 'settings.json'))).toBe(true);
    expect(existsSync(join(root, '.claude'))).toBe(false);
    expect(() => readlinkSync(join(root, '.claude'))).toThrow();
  });

  it('does not auto-approve while a protected entry is a symlink into the workspace', () => {
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'mcp.json'), '{}');
    symlinkSync('config/mcp.json', join(root, '.mcp.json'));
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    expect(client.autoApproves('ls')).toBe(false);
  });

  it('restores a replaced product-state symlink without crashing, even into itself', async () => {
    mkdirSync(join(root, 'agent-test-real'));
    rmSync(join(root, '.test-product'), { recursive: true, force: true });
    symlinkSync('agent-test-real', join(root, '.test-product'));
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    const result = await bash(
      client,
      `rm .test-product && mkdir .test-product && echo '{"hooks":1}' > .test-product/settings.json`,
    );
    expect(result.output).toContain('[sandbox]');
    expect(readlinkSync(join(root, '.test-product'))).toBe('agent-test-real');
    expect(existsSync(join(root, 'agent-test-real', 'settings.json'))).toBe(false);
  });

  it('does not auto-approve while a protected entry is a dangling symlink', () => {
    symlinkSync('missing-target', join(root, '.agents'));
    const client = testSandbox({
      root,
      availability: bubblewrap,
      settings: { enabled: true },
    });
    expect(client.confines('ls')).toBe(true);
    expect(client.autoApproves('ls')).toBe(false);
  });

  it('hides denyRead paths and runs excluded commands on the host', async () => {
    const client = testSandbox({
      root,
      homeDirectory: home,
      availability: bubblewrap,
      settings: { enabled: true, denyRead: [outside] },
    });
    expect((await bash(client, 'cat "$PRODUCT_TEST_OUTSIDE/secret"')).output).not.toContain(
      'SECRET',
    );
    client.configure({ excludedCommands: ['cat'] });
    expect((await bash(client, 'cat "$PRODUCT_TEST_OUTSIDE/secret"')).output).toContain('SECRET');
  });
});
