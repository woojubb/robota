import { formatHeadlessRestrictedNotice } from '../startup/workspace-trust-admission.js';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
import { randomBytes } from 'node:crypto';
import type { IOwnerHandover } from '@robota-sdk/agent-keyring';

import { productSecureMode } from '../product/session-sealing.js';
import { acquireSupervisedDaemonStartLock, canonicalDirectory, createKeyringFileStore, proveWorkspaceDaemon, removeSupervisedDaemonStartLock, stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { openOwnerAtTerminal } from '../secure/owner-at-terminal.js';
import { openSecureTerminal } from '../secure/secure-terminal.js';
import { fingerprintOf } from '../secure/sealing-key-warning.js';
import { launchCertifiedRuntime } from './certified-runtime-launch.js';

import {
  resolveSupervisedDirectory,
  connectSupervisedDaemon,
  listSupervisedSessions,
  type ISupervisedSessionRow,
} from './supervised-session-control.js';
import { launchSupervisedSession } from './supervised-session-launch.js';

export const DAEMON_USAGE = (cliName: string): string =>
  `Usage: ${cliName} daemon start [--json] [--restricted-workspace]\n` +
  `       ${cliName} daemon status [--json]\n` +
  `       ${cliName} daemon stop\n` +
  `       ${cliName} daemon clear-start-lock\n` +
  'In secure mode, a supervising client may hand its inherited spawner descriptor to start with --spawner-fd <fd>.\n';

export interface IDaemonCommandOptions {
  readonly productRuntime: ICliRuntimeContext;
  /** The directory the command runs in; its real path names the workspace. */
  readonly cwd: string;
  /** The environment a started daemon inherits; its transport token never goes through it. */
  readonly env: (workspace: string) => NodeJS.ProcessEnv;
  /**
   * Throws, with the message to show, when a daemon may not start in this workspace. `restricted` is
   * a person's choice to start it without the project's own configuration. The result may report
   * Restricted access selected by workspace admission even when that choice was not explicit.
   */
  readonly admit: (workspace: string, start: { readonly restricted: boolean }) => Promise<void | { readonly restricted: boolean }>;
  /** Whether the workspace is trusted now, so a daemon started in it would load the project's configuration. */
  readonly trusted: (workspace: string) => Promise<boolean>;
  /** Where the command says what it did, to a person; a JSON result goes to `json` instead. */
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Where the result of `--json` goes, for the program that asked for it; `stdout` without it. */
  readonly json?: (text: string) => void;
  readonly root?: string;
  readonly list?: typeof listSupervisedSessions;
  readonly connect?: typeof connectSupervisedDaemon;
  readonly launch?: typeof launchSupervisedSession;
  readonly stop?: typeof stopSupervisedSession;
  /** Serializes starts in one workspace; resolves to the release. */
  readonly lock?: typeof acquireSupervisedDaemonStartLock;
  /** Owner handover for a secure start; tests may supply a scripted terminal. */
  readonly openSecureOwner?: () => Promise<IOwnerHandover | undefined>;
  readonly launchSecure?: typeof launchCertifiedRuntime;
  /** Ends the waits for a runtime, its start included, in place of each step's default; opening a link keeps the link's own limit. */
  readonly deadline?: AbortSignal;
}

type TAction =
  | { readonly action: 'start'; readonly json: boolean; readonly restricted: boolean }
  | { readonly action: 'status'; readonly json: boolean }
  | { readonly action: 'stop' }
  | { readonly action: 'clear-start-lock' };

const START_FLAGS: ReadonlySet<string> = new Set(['--json', '--restricted-workspace']);

function parseDaemonArgs(args: readonly string[]): TAction | undefined {
  const [action, ...flags] = args;
  if (action === 'stop' || action === 'clear-start-lock') return args.length === 1 ? { action } : undefined;
  const allowed = action === 'start' ? START_FLAGS : new Set(['--json']);
  if (action !== 'start' && action !== 'status') return undefined;
  if (flags.some((flag) => !allowed.has(flag)) || new Set(flags).size !== flags.length) return undefined;
  const json = flags.includes('--json');
  return action === 'start'
    ? { action, json, restricted: flags.includes('--restricted-workspace') }
    : { action, json };
}

/** A workspace's live daemon, bound to the process start it was listed with. */
export type TWorkspaceDaemon = ISupervisedSessionRow & { readonly generation: string };

/**
 * The live daemon of `workspace` (a real path), the first by id when more than one answers. Every
 * command that reaches "this workspace's daemon" finds it here, so they cannot disagree about which.
 */
export async function findWorkspaceDaemon(
  workspace: string,
  lookup: { readonly root: string; readonly list?: typeof listSupervisedSessions; readonly deadline?: AbortSignal },
): Promise<TWorkspaceDaemon | undefined> {
  const rows = await (lookup.list ?? listSupervisedSessions)(lookup.root, undefined, {
    cwd: workspace, includeCwd: true, includeGeneration: true, includeDaemon: true, includeName: true, includeSecure: true,
    deadline: lookup.deadline,
  });
  return rows
    .filter((row): row is TWorkspaceDaemon =>
      row.daemon === true && row.liveness === 'alive' && row.control === 'available' &&
      row.cwd === workspace && row.generation !== undefined)
    .sort((a, b) => a.id.localeCompare(b.id))[0];
}

/** Gives the result of a `--json` command to the program that asked for it. */
function giveJson(options: IDaemonCommandOptions, result: Readonly<Record<string, unknown>>): void {
  (options.json ?? options.stdout)(`${JSON.stringify(result)}\n`);
}

function findDaemon(options: IDaemonCommandOptions, workspace: string): Promise<TWorkspaceDaemon | undefined> {
  return findWorkspaceDaemon(workspace, { ...options, root: options.root ?? resolveSupervisedDirectory(options.productRuntime) });
}

/** A public file fingerprint is informational; it is not proof of the daemon's owner. */
function localKeyringFingerprint(runtime: ICliRuntimeContext): { readonly fingerprint: string; readonly verified: false } | null {
  try {
    const store = createKeyringFileStore({ path: runtime.layout.userPaths.keyring, root: runtime.layout.userRoot });
    const loaded = store.load();
    return loaded.status === 'present' ? { fingerprint: fingerprintOf(loaded.keyring), verified: false } : null;
  } catch { return null; }
}

async function startSecureDaemon(
  options: IDaemonCommandOptions,
  workspace: string,
  parsed: Extract<TAction, { readonly action: 'start' }>,
): Promise<number> {
  const runtime = options.productRuntime;
  const root = options.root ?? resolveSupervisedDirectory(runtime);
  const owner = await (options.openSecureOwner ?? (() => openOwnerAtTerminal({
    store: createKeyringFileStore({ path: runtime.layout.userPaths.keyring, root: runtime.layout.userRoot }),
    terminal: openSecureTerminal(),
    purpose: 'start or connect to a secure runtime',
    report: (message) => options.stderr(`${message}\n`),
  })))();
  if (owner === undefined) {
    options.stderr(`Not started: secure mode needs an unlock to start a runtime. Ask the user to run: ${runtime.vocabulary.cliName} daemon start\n`);
    return 1;
  }
  try {
    const release = await (options.lock ?? acquireSupervisedDaemonStartLock)(workspace, root, { removalHint: `${runtime.vocabulary.cliName} daemon clear-start-lock` });
    try {
      const { deadline } = options;
      const rows = await (options.list ?? listSupervisedSessions)(root, undefined, {
        includeGeneration: true, deadline,
      });
      const found = await proveWorkspaceDaemon({ root, workspace, candidates: rows, handover: owner, deadline });
      if (found !== undefined) {
        if (parsed.restricted && found.restricted !== true) throw new Error(`Daemon ${found.id} uses project configuration and cannot be started Restricted.`);
        if (!parsed.restricted && found.restricted === true && await options.trusted(workspace)) throw new Error(`Daemon ${found.id} is Restricted in a trusted workspace. Stop it before starting with project configuration.`);
        if (parsed.json) giveJson(options, { id: found.id, generation: found.generation, mode: 'secure' });
        else options.stdout(`Secure daemon ${found.id} is running in ${workspace}.\n`);
        return 0;
      }
      const admission = await options.admit(workspace, { restricted: parsed.restricted });
      const restricted = parsed.restricted || (typeof admission === 'object' && admission !== null && admission.restricted);
      const started = await (options.launchSecure ?? launchCertifiedRuntime)(workspace, {
        productRuntime: runtime, root, env: options.env(workspace), handover: owner, daemonRole: true, deadline,
        ...(restricted ? { restricted: true } : {}),
      });
      if (parsed.json) giveJson(options, { ...started, mode: 'secure' });
      else options.stdout(`Secure daemon ${started.id} started in ${workspace}.\n`);
      return 0;
    } finally { release(); }
  } finally { owner.dispose(); }
}

/** A running daemon that cannot hand over its connection blocks every later start until it is stopped. */
async function connectRunning(
  options: IDaemonCommandOptions,
  running: TWorkspaceDaemon,
): Promise<string> {
  const cliName = options.productRuntime.vocabulary.cliName;
  try {
    return await (options.connect ?? connectSupervisedDaemon)(running.id, (options.root ?? resolveSupervisedDirectory(options.productRuntime)), running.generation, { deadline: options.deadline });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'The daemon did not hand over its connection.';
    throw new Error(`${reason} Daemon ${running.id} is running but cannot be connected to. Run: ${cliName} daemon stop`);
  }
}

/** Launch this workspace's daemon; one that cannot hand over its connection is stopped again. */
async function launchDaemon(
  options: IDaemonCommandOptions,
  workspace: string,
  restricted: boolean,
): Promise<{ readonly id: string; readonly url: string; readonly restricted: boolean }> {
  const admission = await options.admit(workspace, { restricted });
  const effectiveRestricted = restricted || (typeof admission === 'object' && admission !== null && admission.restricted);
  // The token reaches the child over an inherited pipe, never its command line or environment: any
  // program of this user can read a running process's initial environment. With a token the
  // transport also accepts the desktop app's `file://` origin. The port is left to the transport's
  // default so a busy one is retried.
  const env: NodeJS.ProcessEnv = { ...options.env(workspace) };
  delete env['PRODUCT_WS_PORT'];
  const { id } = await (options.launch ?? launchSupervisedSession)(workspace, {
    env,
    transportToken: randomBytes(32).toString('hex'),
    productRuntime: options.productRuntime,
    root: options.root ?? resolveSupervisedDirectory(options.productRuntime),
    daemon: true,
    deadline: options.deadline,
    ...(restricted ? { restricted: true } : {}),
  });
  try {
    return {
      id,
      url: await (options.connect ?? connectSupervisedDaemon)(id, (options.root ?? resolveSupervisedDirectory(options.productRuntime)), undefined, { deadline: options.deadline }),
      restricted: effectiveRestricted,
    };
  } catch (error) {
    try {
      const rows = await (options.list ?? listSupervisedSessions)((options.root ?? resolveSupervisedDirectory(options.productRuntime)), undefined, {
        cwd: workspace, includeGeneration: true, deadline: options.deadline, cleanup: true,
      });
      const started = rows.find((row) => row.id === id);
      await (options.stop ?? stopSupervisedSession)(id, (options.root ?? resolveSupervisedDirectory(options.productRuntime)), started?.generation, { deadline: options.deadline, cleanup: true });
    } catch {
      // Best effort: the start already failed and says so below.
    }
    throw error;
  }
}

/**
 * `the CLI daemon start|status|stop`: one supervised runtime per workspace that a client, the desktop
 * app first, connects to over WebSocket instead of spawning a runtime of its own. The token-bearing
 * URL is printed only with `--json`, for the program that connects.
 */
export async function runDaemonCommand(
  args: readonly string[],
  options: IDaemonCommandOptions,
): Promise<number> {
  const cliName = options.productRuntime.vocabulary.cliName;
  const parsed = parseDaemonArgs(args);
  if (parsed === undefined) {
    options.stderr(DAEMON_USAGE(cliName));
    return 1;
  }
  try {
    const workspace = canonicalDirectory(options.cwd);
    if (parsed.action === 'clear-start-lock') {
      // Only at the user's request: a start never removes a lock it did not take.
      const removed = removeSupervisedDaemonStartLock(workspace, (options.root ?? resolveSupervisedDirectory(options.productRuntime)));
      if (removed.outcome === 'held') {
        options.stderr(`A daemon start (process ${removed.pid}) is still running in ${workspace}; its lock was kept.\n`);
        return 1;
      }
      options.stdout(removed.outcome === 'removed'
        ? `Removed the daemon start lock in ${workspace}.\n`
        : `No daemon start lock in ${workspace}.\n`);
      return 0;
    }
    if (parsed.action === 'start' && productSecureMode(options.productRuntime)) {
      return await startSecureDaemon(options, workspace, parsed);
    }
    const running = await findDaemon(options, workspace);
    if (parsed.action === 'stop') {
      if (running === undefined) {
        options.stdout(`No daemon is running in ${workspace}.\n`);
        return 0;
      }
      await (options.stop ?? stopSupervisedSession)(running.id, (options.root ?? resolveSupervisedDirectory(options.productRuntime)), running.generation, { deadline: options.deadline });
      options.stdout(`Stopped daemon ${running.id}.\n`);
      return 0;
    }
    if (parsed.action === 'status') {
      if (running === undefined) {
        if (parsed.json) giveJson(options, productSecureMode(options.productRuntime) ? { running: false, mode: 'secure' } : { running: false });
        else options.stdout(`No daemon is running in ${workspace}.\n`);
        return 0;
      }
      if (productSecureMode(options.productRuntime)) {
        if (parsed.json) giveJson(options, { running: true, mode: 'secure', id: running.id, generation: running.generation, control: running.control, keyring: localKeyringFingerprint(options.productRuntime), certified: running.secure?.certified ?? null, verified: false });
        else options.stdout(`Secure daemon ${running.id} reports it is running in ${workspace}.\n`);
        return 0;
      }
      if (parsed.json) giveJson(options, { running: true, id: running.id, url: await connectRunning(options, running) });
      else options.stdout(`Daemon ${running.id} running in ${workspace}.\n`);
      return 0;
    }
    let started = false;
    let restrictedRuntime = parsed.restricted;
    let id: string;
    let url: string;
    // A Restricted start was a person's choice and never gets a daemon with the project's
    // configuration. A plain start takes a Restricted daemon unless the folder is trusted now: the
    // person who trusted it expects that configuration, and anywhere else a new daemon would not
    // have it either.
    const refuseMismatch = async (daemon: TWorkspaceDaemon): Promise<void> => {
      if (parsed.restricted && daemon.restricted !== true) {
        throw new Error(
          `Daemon ${daemon.id} is running in ${workspace} with the project's configuration, so it cannot be started Restricted. Run: ${cliName} daemon stop`,
        );
      }
      if (!parsed.restricted && daemon.restricted === true && await options.trusted(workspace)) {
        throw new Error(
          `Daemon ${daemon.id} is running Restricted in ${workspace}, which is trusted now. To start it with the project's configuration, run: ${cliName} daemon stop`,
        );
      }
    };
    if (running !== undefined) {
      await refuseMismatch(running);
      id = running.id;
      restrictedRuntime = running.restricted === true;
      url = await connectRunning(options, running);
    } else {
      // Starts in one workspace take turns; the one that waited finds the winner's daemon and reuses it.
      const release = await (options.lock ?? acquireSupervisedDaemonStartLock)(workspace, (options.root ?? resolveSupervisedDirectory(options.productRuntime)), { removalHint: `${cliName} daemon clear-start-lock` });
      try {
        const winner = await findDaemon(options, workspace);
        if (winner !== undefined) {
          await refuseMismatch(winner);
          id = winner.id;
          restrictedRuntime = winner.restricted === true;
          url = await connectRunning(options, winner);
        } else {
          ({ id, url, restricted: restrictedRuntime } = await launchDaemon(options, workspace, parsed.restricted));
          started = true;
        }
      } finally {
        release();
      }
    }
    if (restrictedRuntime) options.stderr(`${formatHeadlessRestrictedNotice(options.productRuntime.layout.projectSettingsPaths)}\n`);
    if (parsed.json) giveJson(options, { id, url });
    else options.stdout(`Daemon ${id} ${started ? 'started' : 'running'} in ${workspace}.\n`);
    return 0;
  } catch (error) {
    options.stderr(`${error instanceof Error ? error.message : 'The daemon command failed.'}\n`);
    return 1;
  }
}
