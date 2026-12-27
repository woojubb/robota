/**
 * What an OS-level sandbox lets a command touch, written once per backend.
 *
 * The same policy becomes bubblewrap arguments on Linux and a Seatbelt profile on macOS:
 * - hidden paths are inaccessible even when a parent is writable;
 * - writes are allowed only inside the workspace, the session’s private temporary directory and `allowWrite`;
 * - inside the workspace, the files that configure git, the agent, MCP servers and shells stay
 *   read-only, so a confined command cannot change what the next session trusts;
 * - the network is either reachable or not. There is no per-domain allowlist: that needs a proxy
 *   process the OS cannot enforce, and a boundary here is only worth what the OS enforces.
 */

import { dirname } from 'node:path/posix';

import { PROTECTED_DIRECTORY_NAMES, PROTECTED_FILE_NAMES, type IPathProtectionPolicy } from '@robota-sdk/agent-core';

export interface IOsSandboxPolicy {
  readonly pathProtection?: IPathProtectionPolicy;
  /** The workspace root, real path. Writable. */
  readonly root: string;
  /** The session’s private temporary directory, once allocated. Never a shared temporary root. */
  readonly tempDirectories: readonly string[];
  /** Further writable paths, absolute. */
  readonly allowWrite: readonly string[];
  /** Paths hidden from the command, absolute, with whether each is a directory. */
  readonly denyRead: readonly {
    readonly path: string;
    readonly links?: readonly string[];
    readonly directory: boolean;
  }[];
  readonly network: boolean;
}

/** An isolated worktree's files are ordinary workspace files. */
export function writableContainers(policy?: IPathProtectionPolicy): readonly string[] {
  return [...new Set(['.claude/worktrees', ...(policy?.writableWorktreeContainers ?? [])])];
}

function join(root: string, relative: string): string {
  // A loop, not `/\/+$/`: that pattern rescans every run of slashes and is quadratic on a long one.
  let end = root.length;
  while (end > 0 && root[end - 1] === '/') end -= 1;
  return `${root.slice(0, end)}/${relative}`;
}

/**
 * Workspace entries a confined command must not write, relative to the root. `.git` is read-only
 * as a whole: the files that make git run something (config, hooks, `commondir`, per-worktree
 * config) are too many and too easy to add to for a list inside it to stay complete, so git
 * commands that write run unconfined, through the ordinary permission path.
 */
export function protectedWorkspaceEntries(policy?: IPathProtectionPolicy): readonly string[] {
  return [...new Set([...PROTECTED_DIRECTORY_NAMES, ...(policy?.protectedDirectoryNames ?? []), ...PROTECTED_FILE_NAMES])];
}

export interface IBubblewrapInput {
  readonly policy: IOsSandboxPolicy;
  /** Which of `protectedWorkspaceEntries()` and the writable worktree folders exist. */
  readonly exists: (path: string) => boolean;
  /** Entry names in a directory, for the worktrees whose `.git` file must stay put. */
  readonly listDirectory: (path: string) => readonly string[];
  readonly cwd: string;
  readonly command: string;
  readonly args: readonly string[];
  /**
   * The descriptor `bwrap --seccomp` reads the Unix-socket filter from. Required when the network
   * is off: without it a daemon's socket is still reachable.
   */
  readonly seccompDescriptor?: number;
}

function parents(path: string): string[] {
  const result: string[] = [];
  for (let next = dirname(path); next !== '/' && next !== '.'; next = dirname(next)) {
    result.push(next);
  }
  return result;
}

function contains(root: string, path: string): boolean {
  return root === '/' || root === path || path.startsWith(`${root}/`);
}

/** The `bwrap` argument vector that runs `command args` under the policy. */
export function bubblewrapArguments(input: IBubblewrapInput): string[] {
  const { policy } = input;
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  const grants = [policy.root, ...policy.tempDirectories, ...policy.allowWrite];
  const writable = new Set(grants);
  // A private mount keeps literal /tmp writes working. Explicit grants and workspaces below
  // /tmp are bound back from the host, with broader mounts first so they never cover a child.
  if (!writable.has('/tmp') && !writable.has('/')) args.push('--perms', '1777', '--tmpfs', '/tmp');
  const temporary = policy.tempDirectories[0];
  if (temporary !== undefined) args.push('--setenv', 'TMPDIR', temporary);
  const frozen = new Set<string>();
  const fixed = [
    ...policy.tempDirectories,
    ...policy.denyRead.flatMap(({ path, links = [] }) => [path, ...links]),
  ];
  for (const name of fixed) {
    // A mount point cannot be renamed. Pin every writable ancestor before applying the
    // read-only rules below, so this can never reopen a protected directory.
    const ancestors = parents(name).filter(
      (parent) => grants.some((area) => contains(area, parent)) && input.exists(parent),
    );
    for (const parent of ancestors) writable.add(parent);
    // There is nothing to mount over a missing name or a link itself. Keep its nearest
    // writable parent read-only rather than creating a placeholder on the host.
    if (!input.exists(name) && ancestors[0] !== undefined) frozen.add(ancestors[0]);
  }
  for (const path of [...writable].sort((a, b) => a.length - b.length)) {
    args.push('--bind-try', path, path);
  }
  // A bind over a path that does not exist would create it on the host, so only existing entries
  // are mounted read-only; the client moves aside one a command creates (see the client).
  for (const entry of protectedWorkspaceEntries(policy.pathProtection)) {
    const path = join(policy.root, entry);
    if (input.exists(path)) args.push('--ro-bind', path, path);
  }
  for (const entry of writableContainers(policy.pathProtection)) {
    const path = join(policy.root, entry);
    if (!input.exists(path)) continue;
    args.push('--bind', path, path);
    // A worktree's `.git` file says where its repository is; it stays read-only too.
    for (const name of input.listDirectory(path)) {
      const gitFile = join(path, `${name}/.git`);
      if (input.exists(gitFile)) args.push('--ro-bind', gitFile, gitFile);
    }
  }
  for (const path of policy.pathProtection?.protectedPaths ?? []) {
    if (input.exists(path)) args.push('--ro-bind', path, path);
  }
  for (const path of frozen) args.push('--remount-ro', path);
  const masked = new Set<string>();
  for (const hidden of [...policy.denyRead].sort((a, b) => a.path.length - b.path.length)) {
    if (!input.exists(hidden.path) || [...masked].some((area) => contains(area, hidden.path)))
      continue;
    if (hidden.directory) {
      args.push('--perms', '000', '--tmpfs', hidden.path, '--remount-ro', hidden.path);
    } else {
      args.push('--ro-bind', '/dev/null', hidden.path);
    }
    masked.add(hidden.path);
  }
  if (!policy.network) {
    if (input.seccompDescriptor === undefined) {
      throw new Error('A sandbox without network needs the Unix-socket seccomp filter.');
    }
    args.push('--unshare-net', '--seccomp', String(input.seccompDescriptor));
  }
  // Its own process namespace: a confined command cannot signal or trace the host's processes.
  args.push('--unshare-pid', '--die-with-parent', '--new-session', '--chdir', input.cwd);
  args.push('--', input.command);
  return [...args, ...input.args];
}

function regexEscape(path: string): string {
  return path.replace(/[\\^$.*+?()[\]{}|"]/g, (char) => `\\${char}`);
}

function quote(path: string): string {
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The Seatbelt profile for `sandbox-exec -p`. Later rules win, so the order below is the policy:
 * deny writes, allow the writable places, deny the protected entries again, reopen worktrees.
 */
export function seatbeltProfile(policy: IOsSandboxPolicy): string {
  const writable = [policy.root, ...policy.tempDirectories, ...policy.allowWrite]
    .map((path) => `(subpath ${quote(path)})`)
    .join(' ');
  const protectedEntries = protectedWorkspaceEntries(policy.pathProtection).map((entry) => {
    const path = join(policy.root, entry);
    return PROTECTED_FILE_NAMES.includes(entry)
      ? `(literal ${quote(path)})`
      : `(subpath ${quote(path)})`;
  });
  const worktrees = writableContainers(policy.pathProtection).map(
    (entry) => `(subpath ${quote(join(policy.root, entry))})`,
  );
  // `.git` itself cannot be renamed or replaced, and neither can a worktree's `.git` file.
  const pinned = [
    `(literal ${quote(join(policy.root, '.git'))})`,
    ...writableContainers(policy.pathProtection).map(
      (entry) => `(regex #"^${regexEscape(join(policy.root, entry))}/[^/]+/\\.git$")`,
    ),
  ];
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${writable} (literal "/dev/null") (regex #"^/dev/tty") (regex #"^/dev/fd/"))`,
    `(deny file-write* ${protectedEntries.join(' ')})`,
    `(allow file-write* ${worktrees.join(' ')})`,
    `(deny file-write* ${pinned.join(' ')})`,
    ...((policy.pathProtection?.protectedPaths.length ?? 0) > 0 ? [`(deny file-write* ${policy.pathProtection!.protectedPaths.map((path) => `(subpath ${quote(path)})`).join(' ')})`] : []),
  ];
  if (policy.denyRead.length > 0) {
    const hidden = policy.denyRead.map(({ path }) => `(subpath ${quote(path)})`);
    lines.push(`(deny file-read* file-write* ${hidden.join(' ')})`);
  }
  // A path filter follows the name. Keep every ancestor at that name while siblings
  // remain writable, or renaming a parent would place its contents outside the filter.
  // The temporary folder must stay at its name for the session to remove it.
  const fixed = [
    ...policy.tempDirectories.flatMap((path) => [path, ...parents(path)]),
    ...policy.denyRead.flatMap(({ path, links = [] }) => [
      ...parents(path),
      ...links,
      ...links.flatMap(parents),
    ]),
  ];
  const ancestors = [...new Set(fixed)].map((path) => `(literal ${quote(path)})`);
  if (ancestors.length > 0) lines.push(`(deny file-write-unlink ${ancestors.join(' ')})`);
  if (!policy.network) lines.push('(deny network*)');
  return lines.join('\n');
}
