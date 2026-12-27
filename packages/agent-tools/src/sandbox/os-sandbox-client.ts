import type { IPathProtectionPolicy } from '@robota-sdk/agent-core';
/**
 * OS-level confinement of shell commands over the host filesystem: bubblewrap on
 * Linux and WSL2, Seatbelt (`sandbox-exec`) on macOS. Other platforms have no backend; the client
 * reports that instead of pretending.
 *
 * It is a `shared` sandbox client: file tools stay on the host under the path guard, and the shell
 * tool starts the wrapped invocation itself. Settings are live — `/sandbox` changes them for the
 * next command without rebuilding the session.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { splitCommandSegments } from '@robota-sdk/agent-core';
import { endWithProcess, resolvePlatformShell, withChildSession } from '@robota-sdk/agent-core/node';

import {
  bubblewrapArguments,
  protectedWorkspaceEntries,
  seatbeltProfile,
  writableContainers,
} from './os-sandbox-policy.js';
import { unixSocketSeccompFilter } from './os-sandbox-seccomp.js';

import type { IOsSandboxPolicy } from './os-sandbox-policy.js';
import type {
  ICommandInvocation,
  ISandboxClient,
  ISandboxRunOptions,
  ISandboxRunResult,
} from './types.js';

export type TOsSandboxBackend = 'bubblewrap' | 'seatbelt';

export interface IOsSandboxSettings {
  /** Confine shell commands. */
  readonly enabled: boolean;
  /** A confined command runs without a prompt; deny and ask rules still apply first. */
  readonly autoAllowBashIfSandboxed: boolean;
  /** Commands (first word) that run unconfined and take the ordinary permission path. */
  readonly excludedCommands: readonly string[];
  /** Further writable paths: absolute, `~/`-relative, or relative to the workspace. */
  readonly allowWrite: readonly string[];
  /** Paths hidden from confined commands, written the same way. */
  readonly denyRead: readonly string[];
  /** Whether confined commands may reach the network. */
  readonly network: boolean;
}

export const DEFAULT_OS_SANDBOX_SETTINGS: IOsSandboxSettings = Object.freeze({
  enabled: false,
  autoAllowBashIfSandboxed: true,
  excludedCommands: [],
  allowWrite: [],
  denyRead: [],
  network: false,
});

/** What this machine can do, found once at startup. */
export interface IOsSandboxAvailability {
  readonly backend?: TOsSandboxBackend;
  /** The backend's executable, when found and working. */
  readonly executable?: string;
  /** What to install or fix, when the platform has a backend but it cannot run. */
  readonly missing: readonly string[];
  /** Set when the platform has no backend at all. */
  readonly unsupportedPlatform?: string;
}

export interface IDetectOsSandboxOptions {
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  /** Test seam; production runs the probe with `spawnSync`. */
  readonly probe?: (command: string, args: readonly string[]) => { ok: boolean; detail?: string };
}

const SEATBELT_EXECUTABLE = '/usr/bin/sandbox-exec';

function defaultProbe(command: string, args: readonly string[]): { ok: boolean; detail?: string } {
  const result = spawnSync(command, [...args], withChildSession({ timeout: 5_000, encoding: 'utf8' }));
  if (result.error !== undefined) return { ok: false, detail: result.error.message };
  const detail = (result.stderr ?? '').trim().split('\n')[0];
  return result.status === 0 ? { ok: true } : { ok: false, ...(detail ? { detail } : {}) };
}

/** Find the platform's backend and check it can actually start a sandbox here. */
export function detectOsSandbox(options: IDetectOsSandboxOptions = {}): IOsSandboxAvailability {
  const platform = options.platform ?? process.platform;
  const probe = options.probe ?? defaultProbe;
  if (platform === 'linux') {
    if (unixSocketSeccompFilter(options.arch ?? process.arch) === undefined) {
      return {
        backend: 'bubblewrap',
        missing: [
          `a seccomp filter for ${options.arch ?? process.arch} (x64 and arm64 are supported)`,
        ],
      };
    }
    // Mount /proc like every confined command does: where it cannot be mounted (a container that
    // masks it) the sandbox must be reported unavailable, not fail on each command.
    const check = probe('bwrap', [
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--unshare-pid',
      'true',
    ]);
    if (check.ok) return { backend: 'bubblewrap', executable: 'bwrap', missing: [] };
    const reason = check.detail?.includes('ENOENT')
      ? 'bubblewrap (install the `bubblewrap` package)'
      : `bubblewrap cannot create a sandbox here${check.detail ? `: ${check.detail}` : ''}`;
    return { backend: 'bubblewrap', missing: [reason] };
  }
  if (platform === 'darwin') {
    const check = probe(SEATBELT_EXECUTABLE, ['-p', '(version 1)(allow default)', '/usr/bin/true']);
    if (check.ok) return { backend: 'seatbelt', executable: SEATBELT_EXECUTABLE, missing: [] };
    return {
      backend: 'seatbelt',
      missing: [`sandbox-exec cannot run${check.detail ? `: ${check.detail}` : ''}`],
    };
  }
  return { missing: [], unsupportedPlatform: platform };
}

export interface IOsSandboxClientOptions {
  readonly pathProtection?: IPathProtectionPolicy;
  readonly projectStateDirectory: string;
  readonly userQuarantineDirectory: string;
  /** The workspace root. */
  readonly root: string;
  readonly availability: IOsSandboxAvailability;
  readonly settings?: Partial<IOsSandboxSettings>;
  readonly homeDirectory?: string;
  /**
   * Paths a confined command can never read, whatever the settings say — the host's own credential
   * material. Added to the settings' `denyRead`, never replaced by a settings change.
   */
  readonly hiddenPaths?: readonly string[];
}

export interface IOsSandboxStatus {
  readonly settings: IOsSandboxSettings;
  readonly availability: IOsSandboxAvailability;
  /** Settings ask for confinement and the backend can provide it. */
  readonly active: boolean;
}

function realPathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

type IProtectedEntryState =
  | { readonly path: string; readonly kind: 'missing' | 'present' }
  | { readonly path: string; readonly kind: 'symlink'; readonly target: string };

/** Give the owner read, write and search permission throughout an entry, never following links. */
function grantOwnerAccess(path: string, directoriesOnly = false): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (directoriesOnly && !stat.isDirectory())) return;
  chmodSync(path, stat.mode | 0o700);
  if (!stat.isDirectory()) return;
  for (const name of readdirSync(path)) grantOwnerAccess(`${path}/${name}`, directoriesOnly);
}

function isSymbolicLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Keep links on the way to a hidden name fixed as well as the target. A missing leaf
 * still has a real parent, so resolve the existing prefix before applying the policy. */
function hiddenEntry(path: string): IOsSandboxPolicy['denyRead'][number] {
  const links: string[] = [];
  let existing = path;
  for (let part = path; dirname(part) !== part; part = dirname(part)) {
    if (isSymbolicLink(part)) links.push(join(realPathOrSelf(dirname(part)), basename(part)));
    if (existing === part && !existsSync(part)) existing = dirname(part);
  }
  const resolved =
    existing === path || links.length === 0
      ? realPathOrSelf(path)
      : join(realPathOrSelf(existing), path.slice(existing.length));
  return { path: resolved, directory: isDirectory(resolved), ...(links.length ? { links } : {}) };
}

/** The program a command starts first — what `excludedCommands` names. */
function firstProgram(command: string): string {
  return command.trim().split(/\s+/)[0]!;
}

/** Quoted text every shell ends at the same quote and expands nothing in. */
const LITERAL_QUOTE = /'[^'\\]*'|"[^"$`\\]*"/g;
/** Words joined by `&&` or `;`. `"` stands for a literal quote. */
const PLAIN_LIST = /^(?:[\w \t./:=@%+,~^*?;"-]|&&)*$/;

/**
 * The commands of a line that is nothing but plain words and literal quotes joined by `&&` or `;`,
 * and `undefined` for any other line. What leaves the sandbox is decided by the syntax this knows, not
 * by the syntax it can name as dangerous: a substitution, a function definition or a here-document
 * starts programs that cutting a line at its separators does not show.
 */
function plainCommands(shellCommand: string): string[] | undefined {
  if (/['"]/.test(shellCommand.replace(LITERAL_QUOTE, ''))) return undefined;
  const words = shellCommand.replace(LITERAL_QUOTE, '"');
  return PLAIN_LIST.test(words) ? words.split(/&&|;/) : undefined;
}

/** What a refused write says: Seatbelt denies it, and a read-only bubblewrap mount rejects it. */
const REFUSED_WRITE = /operation not permitted|read-only file system|permission denied/i;

export class OsSandboxClient implements ISandboxClient {
  readonly filesystem = 'shared' as const;
  private readonly root: string;
  private readonly pathProtection: IPathProtectionPolicy;
  private readonly projectStateDirectory: string;
  private readonly userQuarantineDirectory: string;
  private readonly availability: IOsSandboxAvailability;
  private readonly homeDirectory: string;
  private readonly hiddenPaths: readonly string[];
  private current: IOsSandboxSettings;
  // One client (and its shell tools) can serve several concurrent sessions. Standalone calls
  // without an id use a separate slot, which their owner releases with releaseSession().
  private readonly temporaryDirectories = new Map<string | undefined, string>();
  private inFlight = 0;
  private baseline: IProtectedEntryState[] = [];
  /** Entries a clean-up could not restore, with the state they must return to. */
  private readonly unresolved = new Map<string, IProtectedEntryState>();
  private readonly watchers = new Set<(settings: IOsSandboxSettings) => void>();

  constructor(options: IOsSandboxClientOptions) {
    if (!/^[a-zA-Z0-9._-]+$/.test(options.projectStateDirectory) || ['.', '..'].includes(options.projectStateDirectory)) {
      throw new Error('A safe project state directory is required');
    }
    if (!isAbsolute(options.userQuarantineDirectory)) throw new Error('An absolute quarantine directory is required');
    this.projectStateDirectory = options.projectStateDirectory;
    this.userQuarantineDirectory = options.userQuarantineDirectory;
    this.pathProtection = Object.freeze({
      protectedDirectoryNames: Object.freeze([...new Set([options.projectStateDirectory, ...(options.pathProtection?.protectedDirectoryNames ?? [])])]),
      protectedPaths: Object.freeze([...(options.pathProtection?.protectedPaths ?? [])]),
      writableWorktreeContainers: Object.freeze([...(options.pathProtection?.writableWorktreeContainers ?? [])]),
    });
    this.root = realPathOrSelf(options.root);
    this.availability = options.availability;
    this.homeDirectory = options.homeDirectory ?? homedir();
    this.hiddenPaths = Object.freeze([...(options.hiddenPaths ?? [])]);
    this.current = { ...DEFAULT_OS_SANDBOX_SETTINGS, ...options.settings };
  }

  status(): IOsSandboxStatus {
    return {
      settings: this.current,
      availability: this.availability,
      active: this.current.enabled && this.availability.executable !== undefined,
    };
  }

  /**
   * What the shell tools tell the model about confinement, from the settings in force now. Empty while
   * the sandbox is off or cannot run, so the model is never told about a boundary that is not there.
   * The same sentences the refused-write note relies on: a model that reads them up front does not
   * have to learn the sandbox from a failed write.
   */
  describeConfinement(): string | undefined {
    if (!this.status().active) return undefined;
    const extra = this.allowedPaths();
    const worktrees = writableContainers(this.pathProtection);
    const lines = [
      'Commands run under the OS sandbox. Write only inside the workspace and the session’s private $TMPDIR' +
        (extra.length > 0
          ? `, and inside these extra write paths the settings allow: ${extra.join(', ')}.`
          : '.'),
      (this.availability.backend === 'bubblewrap'
        ? 'By default /tmp is private to each command. Use $TMPDIR to share temporary files across this session.'
        : 'By default shared temporary folders such as /tmp are read-only. Use $TMPDIR instead.') +
        ' Hidden paths cannot be read, written, moved or replaced, even inside an allowed folder.',
      `Inside the workspace these entries are read-only for a command, so a write to one is refused: ${protectedWorkspaceEntries(this.pathProtection).join(', ')}. ` +
        `The worktree folders ${worktrees.join(', ')} stay writable, but a worktree's own \`.git\` file is read-only.`,
      this.current.network
        ? 'Commands have network access.'
        : 'Commands have no network access.',
    ];
    if (this.current.excludedCommands.length > 0) {
      lines.push(
        "The user's settings run these programs on the host, outside the sandbox, under the usual " +
          `permission rules: ${this.current.excludedCommands.join(', ')}. To run one of them on the host, ` +
          'send a line made only of commands that start those programs, with no cd and no other program, ' +
          'joined by `&&` or `;` in plain words and quotes, where a double-quoted part may not contain `$`, a backtick or a backslash and a single-quoted part may not contain a backslash; ' +
          'any other shell syntax keeps such a line confined.' +
          (this.current.excludedCommands.includes('git')
            ? ' For example: `git add -A && git commit -m "message"`.'
            : ''),
      );
    }
    return lines.join('\n');
  }

  /** Change the settings for the next command, and tell whoever watches them. */
  configure(settings: Partial<IOsSandboxSettings>): void {
    this.current = { ...this.current, ...settings };
    for (const watcher of this.watchers) watcher(this.current);
  }

  /**
   * Be told the settings after each change, for as long as the returned function is not called. A
   * copy of this sandbox in another process (a subagent's) follows the user's change this way.
   */
  watchSettings(watcher: (settings: IOsSandboxSettings) => void): () => void {
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
    };
  }

  /** Whether `shellCommand` would run confined. */
  confines(shellCommand: string): boolean {
    if (!this.status().active) return false;
    // An exclusion names one program; a line that runs anything else with it stays confined.
    const commands =
      splitCommandSegments(shellCommand).length === 1
        ? [shellCommand]
        : plainCommands(shellCommand);
    return !commands?.every((command) =>
      this.current.excludedCommands.includes(firstProgram(command)),
    );
  }

  autoApproves(shellCommand: string): boolean {
    if (!this.current.autoAllowBashIfSandboxed || !this.confines(shellCommand)) return false;
    if (this.unresolved.size > 0) return false;
    // A protected entry that is a symlink is only as read-only as every directory on its target's
    // path: one that dangles, or points back into the writable workspace, can be redirected by the
    // command (create the target, or swap a directory along the way). A person decides instead.
    return !this.protectedEntryStates().some(
      (state) => state.kind === 'symlink' && !this.resolvesOutsideWritableWorkspace(state.path),
    );
  }

  /** Each command in the session finds the same private directory, including a goal check. */
  private temporaryDirectory(sessionId?: string): string {
    const existing = this.temporaryDirectories.get(sessionId);
    if (existing !== undefined) return existing;
    const path = mkdtempSync(join(realpathSync(tmpdir()), 'agent-sandbox-'));
    this.temporaryDirectories.set(sessionId, path);
    return path;
  }

  releaseSession(sessionId?: string): void {
    const path = this.temporaryDirectories.get(sessionId);
    if (path === undefined) return;
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (error) {
      if (!['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      // Commands have drained. Only directory permissions are needed to remove their contents.
      // A file could be a hard link to a host file, so never change a file's permissions here.
      grantOwnerAccess(path, true);
      rmSync(path, { recursive: true, force: true });
    }
    this.temporaryDirectories.delete(sessionId);
  }

  wrapCommand(invocation: ICommandInvocation, shellCommand: string): ICommandInvocation {
    if (!this.confines(shellCommand)) return invocation;
    const temporary = this.temporaryDirectory(invocation.sessionId);
    const policy = this.policy(invocation.sessionId);
    const executable = this.availability.executable!;
    if (this.availability.backend === 'seatbelt') {
      return {
        command: executable,
        args: [
          '-p',
          seatbeltProfile(policy),
          '/usr/bin/env',
          `TMPDIR=${temporary}`,
          invocation.command,
          ...invocation.args,
        ],
        cwd: invocation.cwd,
        afterExit: (output) => this.explainRefusedWrite(output),
      };
    }
    const filter = policy.network ? undefined : unixSocketSeccompFilter();
    // The configured directory contains host state: made before the command, so it is mounted
    // read-only and nothing the host writes there is caught up in `restoreProtectedEntries`.
    if (
      !this.protectedEntryStates().some(
        (state) => state.path === `${this.root}/${this.projectStateDirectory}` && state.kind === 'symlink',
      )
    ) {
      mkdirSync(`${this.root}/${this.projectStateDirectory}`, { recursive: true });
    }
    // One baseline for every confined command in flight: taken when the first starts, restored
    // against when the last ends. A per-command baseline taken while another command runs would
    // record that command's planted entry as the state to restore.
    const args = bubblewrapArguments({
      policy,
      // A protected entry that is a symlink is not mounted: its target outside the workspace is
      // already read-only, one inside refuses auto-approval, and the link itself is restored
      // after exit if the command replaced it.
      exists: (path) => existsSync(path) && !isSymbolicLink(path),
      listDirectory: (path) => readdirSync(path),
      cwd: invocation.cwd,
      command: invocation.command,
      args: invocation.args,
      ...(filter !== undefined ? { seccompDescriptor: 3 } : {}),
    });
    if (this.inFlight === 0) {
      // An entry a clean-up could not restore keeps its earlier state, so it is never taken for
      // a legitimate one.
      this.baseline = this.protectedEntryStates().map(
        (state) => this.unresolved.get(state.path) ?? state,
      );
    }
    this.inFlight += 1;
    let finished = false;
    return {
      command: executable,
      args,
      cwd: invocation.cwd,
      ...(filter !== undefined ? { inputDescriptors: [filter] } : {}),
      // Restores against the burst's baseline as each command ends, so a planted entry lives no
      // longer than the command that planted it; the baseline itself resets once none is running.
      afterExit: (output) => {
        if (finished) return undefined;
        finished = true;
        this.inFlight -= 1;
        const notes = [
          this.restoreProtectedEntries(this.baseline),
          this.explainRefusedWrite(output),
        ].filter((note) => note !== undefined);
        return notes.length > 0 ? notes.join('\n') : undefined;
      },
    };
  }

  /**
   * Why a protected entry refused a write, for whoever reads the output: the error itself looks like
   * a broken repository, and nothing else tells the model that the line, not the command, is confined.
   * It names the user's setting as what lets git run on the host: a careful model takes a bare hint
   * that git works outside the sandbox for an invitation to get around it, and rightly declines.
   */
  private explainRefusedWrite(output: string): string | undefined {
    const entries = protectedWorkspaceEntries(this.pathProtection);
    const lines = output.split('\n').filter((line) => REFUSED_WRITE.test(line));
    const refused = lines
      .flatMap((line) => line.split(/[\s'"`:/]+/))
      .find((part) => entries.includes(part));
    if (refused === undefined) {
      if (this.availability.backend !== 'seatbelt' || lines.length === 0) return undefined;
      const shared = ['/tmp', realPathOrSelf(tmpdir()), tmpdir()];
      return lines.some((line) => shared.some((path) => line.includes(`${path}/`)))
        ? '[sandbox] Shared temporary folders are read-only by default. Write temporary files in "$TMPDIR" instead.'
        : undefined;
    }
    const remedy =
      refused === '.git' && this.current.excludedCommands.includes('git')
        ? "The user's settings run git itself on the host, under the usual permission rules, for a " +
          'line made only of git commands joined by `&&` or `;` in plain words and quotes, where a ' +
          'double-quoted part may not contain `$`, a backtick or a backslash and a single-quoted part may ' +
          'not contain a backslash: send the git command on its own, or joined that way, without cd or any other program.'
        : 'Only the user can change that, in the sandbox settings.';
    return `[sandbox] ${refused} is read-only for a confined command. ${remedy}`;
  }

  /**
   * How each protected entry stands before a command: bubblewrap can mount an existing entry
   * read-only, but not one that does not exist yet, and a symlink it mounts through to its target
   * while the link itself stays replaceable. Read with `lstat`, so a dangling link is not "missing".
   */
  private protectedEntryStates(): IProtectedEntryState[] {
    return protectedWorkspaceEntries(this.pathProtection).map((entry) => {
      const path = `${this.root}/${entry}`;
      try {
        const stat = lstatSync(path);
        return stat.isSymbolicLink()
          ? { path, kind: 'symlink' as const, target: readlinkSync(path) }
          : { path, kind: 'present' as const };
      } catch {
        return { path, kind: 'missing' as const };
      }
    });
  }

  /**
   * Undo what the command did to protected entries it could reach: one it created where none
   * existed is moved into the selected quarantine directory, and a symlink it replaced is restored. Moved,
   * not deleted, so nothing the host wrote meanwhile is lost.
   */
  /** Whether a path's real location is under the read-only mounts: not the workspace, temp or `allowWrite`. */
  private resolvesOutsideWritableWorkspace(path: string): boolean {
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      return false;
    }
    const policy = this.policy();
    return ![policy.root, ...policy.tempDirectories, ...policy.allowWrite].some(
      (area) => real === area || real.startsWith(`${area}/`),
    );
  }

  /**
   * Never throws: this runs as the command's process closes, and an exception there would take the
   * host down and leave the entry in place. The quarantine is outside the workspace, under the
   * configured user state directory, where the command cannot reach it; what cannot be moved there is removed.
   */
  private restoreProtectedEntries(before: readonly IProtectedEntryState[]): string | undefined {
    const quarantine = `${this.quarantineRoot(before)}/${Date.now()}-${randomUUID()}`;
    const notes: string[] = [];
    for (const state of before) {
      if (state.kind === 'present') continue;
      try {
        const now = this.protectedEntryStates().find((entry) => entry.path === state.path)!;
        if (state.kind === 'missing' && now.kind === 'missing') {
          this.unresolved.delete(state.path);
          continue;
        }
        if (state.kind === 'symlink' && now.kind === 'symlink' && now.target === state.target) {
          this.unresolved.delete(state.path);
          continue;
        }
        if (now.kind !== 'missing') notes.push(this.setAside(state.path, quarantine));
        if (state.kind === 'symlink') symlinkSync(state.target, state.path);
        this.unresolved.delete(state.path);
      } catch (error) {
        // allow-fallback: never thrown into the host. Fail closed instead: the entry keeps its
        // before-state for the next baseline, so it is retried, and nothing is auto-approved
        // until it is gone.
        this.unresolved.set(state.path, state);
        notes.push(
          `could not restore ${state.path} (${error instanceof Error ? error.message : String(error)}); ` +
            'commands will ask until it is removed',
        );
      }
    }
    if (notes.length === 0) return undefined;
    return (
      `[sandbox] A confined command may not create or replace git, agent, MCP or shell ` +
      `configuration: ${notes.join('; ')}.`
    );
  }

  /**
   * Where set-aside entries go: the configured workspace state directory, when it was a real directory before
   * the command — then it was mounted read-only, so the command could not reach it, and a rename
   * within one filesystem needs no permission inside the entry. Otherwise the configured user quarantine directory.
   * Decided from the baseline: what is there now may be the command's own replacement.
   */
  private quarantineRoot(before: readonly IProtectedEntryState[]): string {
    const stateRoot = `${this.root}/${this.projectStateDirectory}`;
    const wasDirectory = before.some((state) => state.path === stateRoot && state.kind === 'present');
    return wasDirectory
      ? `${stateRoot}/sandbox-quarantine`
      : this.userQuarantineDirectory;
  }

  private setAside(path: string, quarantine: string): string {
    const destination = `${quarantine}/${basename(path)}`;
    mkdirSync(quarantine, { recursive: true });
    try {
      renameSync(path, destination);
    } catch (error) {
      // The command may have taken away its own write permission (moving a directory needs it)
      // or the quarantine may be on another filesystem; the owner can always give it back. Not
      // while another confined command runs: it could swap a directory for a symlink between the
      // check and the chmod. The entry is then retried when the last command ends.
      if (this.inFlight > 0) throw error;
      grantOwnerAccess(path);
      if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
        cpSync(path, destination, { recursive: true, verbatimSymlinks: true });
        rmSync(path, { recursive: true, force: true });
      } else {
        renameSync(path, destination);
      }
    }
    return `moved ${path} to ${destination}`;
  }

  private absolute(path: string): string {
    const expanded =
      path === '~' || path.startsWith('~/') ? `${this.homeDirectory}${path.slice(1)}` : path;
    return isAbsolute(expanded) ? expanded : resolve(this.root, expanded);
  }

  private allowedPaths(): string[] {
    return this.current.allowWrite.map((path) => realPathOrSelf(this.absolute(path)));
  }

  /** The policy for the current settings, with every path made absolute and real. */
  policy(sessionId?: string): IOsSandboxPolicy {
    const temp = this.temporaryDirectories.get(sessionId);
    return {
      root: this.root,
      pathProtection: this.pathProtection,
      tempDirectories: temp === undefined ? [] : [temp],
      allowWrite: this.allowedPaths(),
      denyRead: [...new Set([...this.hiddenPaths, ...this.current.denyRead])].map((path) =>
        hiddenEntry(this.absolute(path)),
      ),
      network: this.current.network,
    };
  }

  run(command: string, options: ISandboxRunOptions = {}): Promise<ISandboxRunResult> {
    const shell = resolvePlatformShell();
    const cwd = options.workingDirectory ?? this.root;
    const invocation = this.wrapCommand(
      {
        command: shell.command,
        args: shell.commandArgs(command),
        cwd,
        sessionId: options.sessionId,
      },
      command,
    );
    return new Promise((resolveRun, reject) => {
      const extra = invocation.inputDescriptors ?? [];
      let child: ReturnType<typeof spawn>;
      try {
        // Its own session in secure mode, ended with this process.
        child = endWithProcess(
          spawn(
            invocation.command,
            [...invocation.args],
            withChildSession({
              cwd: invocation.cwd,
              stdio: ['ignore', 'pipe', 'pipe', ...extra.map(() => 'pipe' as const)],
              ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
            }),
          ),
        );
      } catch (error) {
        invocation.afterExit?.('');
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      extra.forEach((data, index) => {
        const stream = child.stdio[index + 3] as NodeJS.WritableStream | null;
        // bwrap may exit before reading it; that is the command's failure, not the host's.
        stream?.on('error', () => undefined);
        stream?.end(Buffer.from(data));
      });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('error', (error) => {
        invocation.afterExit?.('');
        reject(error);
      });
      child.on('close', (code) => {
        const note = invocation.afterExit?.(`${stdout}\n${stderr}`);
        const out = note === undefined ? stdout : `${stdout}\n${note}`;
        resolveRun({ stdout: out, ...(stderr ? { stderr } : {}), exitCode: code ?? 1 });
      });
    });
  }

  readFile(path: string): Promise<string> {
    return Promise.resolve(readFileSync(path, 'utf8'));
  }

  writeFile(path: string, content: string): Promise<void> {
    writeFileSync(path, content, 'utf8');
    return Promise.resolve();
  }
}
