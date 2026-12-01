import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import type { INativeSpawnOptions, INativeSpawnedProcess } from './native-sdk.js';

import { assertExecutableUnchanged, type IVerifiedExecutable } from './native-executable.js';
import { refusal } from './refusal.js';

/** The variable the native runtime reads its subscription token from. */
export const NATIVE_CREDENTIAL_VARIABLE = 'CLAUDE_CODE_OAUTH_TOKEN';
const SANDBOX_EXECUTABLE = '/usr/bin/sandbox-exec';
const PROCESS_TABLE = '/bin/ps';

/**
 * Where the native process may connect: `loopback` reaches only this machine (the qualification's
 * simulated model API); `model-service` adds outbound HTTPS and name resolution for the real service.
 */
export type TNativeNetwork = 'loopback' | 'model-service';

const MODEL_SERVICE_ORIGIN = 'https://api.anthropic.com';

/** An HTTP API root on a literal loopback address with an explicit, non-default port. */
export function isLoopbackDestination(baseURL: string | undefined): boolean {
  if (baseURL === undefined || !URL.canParse(baseURL)) return false;
  const url = new URL(baseURL);
  return (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
    url.port !== '' &&
    url.port !== '0' &&
    (baseURL === url.origin || baseURL === url.origin + '/')
  );
}

/** Bind the credential destination before the runtime or its launcher can be loaded. */
export function checkedDestination(
  provider: string,
  baseURL: string | undefined,
  network: TNativeNetwork = 'model-service',
): URL | undefined {
  if (network === 'loopback') {
    if (baseURL !== undefined && isLoopbackDestination(baseURL)) return new URL(baseURL);
    throw refusal(provider, 'use an HTTP loopback IP root with an explicit test port');
  }
  if (baseURL === undefined) return undefined;
  if (baseURL === MODEL_SERVICE_ORIGIN || baseURL === MODEL_SERVICE_ORIGIN + '/')
    return new URL(baseURL);
  throw refusal(
    provider,
    'the native model service requires https://api.anthropic.com/ or no base URL',
  );
}

/**
 * The native process environment, built from nothing: none of the host's variables (its
 * credentials, proxies or destination overrides) reach the native process unless listed here, and
 * the credential is not among them; only the launch adds it.
 */
export function nativeEnvironment(input: {
  readonly scratch: string;
  readonly destination: URL | undefined;
}): Record<string, string> {
  return {
    HOME: join(input.scratch, 'home'),
    CLAUDE_CONFIG_DIR: join(input.scratch, 'config'),
    TMPDIR: join(input.scratch, 'tmp'),
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    // Deferred tool loading adds a native placeholder tool to every model request.
    ENABLE_TOOL_SEARCH: 'false',
    ...(input.destination !== undefined
      ? { ANTHROPIC_BASE_URL: input.destination.toString().replace(/\/$/u, '') }
      : {}),
  };
}

function quote(path: string): string {
  return `"${path.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`;
}

/**
 * The services through which a process could reach the login keychain, start or drive other
 * programs, or read what the user copied.
 */
const DENIED_SERVICES = [
  '(global-name "com.apple.SecurityServer")',
  '(global-name "com.apple.securityd")',
  '(global-name "com.apple.security.agent")',
  '(global-name "com.apple.coreservices.launchservicesd")',
  '(global-name-regex #"^com\\.apple\\.lsd\\.")',
  '(global-name "com.apple.coreservices.appleevents")',
  '(global-name-regex #"^com\\.apple\\.pasteboard\\.")',
];

/**
 * The process sandbox the native executable runs in: it reads nothing under the user's home or the
 * user's temporary directory (where other turns keep their scratch directories) except itself and
 * its own scratch directory, writes only that scratch directory, starts no other program, cannot
 * reach the services in `DENIED_SERVICES`, and connects only where `network` allows. Path names
 * under the denied trees stay visible so the process can resolve its own paths.
 */
export function sandboxProfile(input: {
  readonly executable: string;
  readonly scratch: string;
  readonly home: string;
  /** The user's temporary directory, real path. */
  readonly temporary: string;
  readonly privateStateRoot?: string;
  readonly network: TNativeNetwork;
}): string {
  const executable = quote(input.executable);
  const scratch = quote(input.scratch);
  const hidden = [input.home, input.temporary, input.privateStateRoot]
    .flatMap((path) => (path === undefined ? [] : [`(subpath ${quote(path)})`]))
    .join(' ');
  const lines = [
    '(version 1)',
    '(allow default)',
    `(deny file-read* ${hidden})`,
    `(allow file-read-metadata ${hidden})`,
    `(allow file-read* (literal ${executable}) (subpath ${scratch}))`,
    '(deny file-write*)',
    `(allow file-write* (subpath ${scratch}) (literal "/dev/null") (regex #"^/dev/tty") (regex #"^/dev/fd/"))`,
    '(deny process-exec)',
    `(allow process-exec (literal ${executable}))`,
    `(deny mach-lookup ${DENIED_SERVICES.join(' ')})`,
    '(deny network*)',
    '(allow network* (remote ip "localhost:*"))',
  ];
  if (input.network === 'model-service') {
    lines.push(
      '(allow network-outbound (remote tcp "*:443"))',
      '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
    );
  }
  return lines.join('\n');
}

export interface INativeLaunch {
  readonly provider: string;
  readonly executable: IVerifiedExecutable;
  readonly scratch: string;
  readonly privateStateRoot?: string;
  readonly network: TNativeNetwork;
  /** Held only here and handed only to the child's environment. */
  readonly credential: string;
  /** Aborted when the turn fails or its cancel is not stopped cleanly: the native process tree is killed at once. */
  readonly terminate: AbortSignal;
  readonly onStderr?: (text: string) => void;
}

/** Every live process descended from `root`, from one reading of the process table. */
function descendantsOf(root: number): number[] {
  let table: string;
  try {
    table = execFileSync(PROCESS_TABLE, ['-A', '-o', 'pid=,ppid='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
    });
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of table.split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/u).map(Number);
    if (pid === undefined || parent === undefined || !Number.isSafeInteger(pid)) continue;
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const found: number[] = [];
  const pending = [root];
  while (pending.length > 0)
    for (const pid of children.get(pending.pop()!) ?? []) {
      found.push(pid);
      pending.push(pid);
    }
  return found;
}

/**
 * Kill a native process and everything it started, at once. It is stopped first, so while its
 * descendants are found it can start nothing more: no other process and no other model request.
 */
export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(pid, 'SIGSTOP');
  } catch {
    // Already gone; the kill below is then a no-op.
  }
  for (const descendant of descendantsOf(pid)) {
    try {
      process.kill(descendant, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  child.kill('SIGKILL');
}

/** The platforms this provider can confine the native process on. */
export function assertSandboxAvailable(provider: string): void {
  if (process.platform !== 'darwin')
    throw refusal(provider, `no supported process sandbox exists on ${process.platform}`);
}

/**
 * The SDK's process launcher, replaced so the only program it can start is the verified
 * executable, inside the sandbox, with the credential added to that one environment.
 *
 * The SDK stops its process only after a close grace: it ends the process input and signals the
 * process seconds later. Meanwhile the native runtime keeps running its own loop: every call it can
 * no longer get answered counts as refused, and it asks the model again. So the process is also
 * bound to `launch.terminate`: a failed turn kills the process tree at once, and only a
 * completed turn is left to the SDK's clean shutdown.
 */
export function createNativeLauncher(
  launch: INativeLaunch,
): (options: INativeSpawnOptions) => INativeSpawnedProcess {
  assertSandboxAvailable(launch.provider);
  const profile = sandboxProfile({
    executable: launch.executable.path,
    scratch: launch.scratch,
    home: realpathSync(homedir()),
    temporary: realpathSync(tmpdir()),
    privateStateRoot: launch.privateStateRoot,
    network: launch.network,
  });
  return (options) => {
    if (options.command !== launch.executable.path)
      throw refusal(
        launch.provider,
        'the native SDK asked to start a program other than the verified executable',
      );
    assertExecutableUnchanged(launch.provider, launch.executable);
    launch.terminate.throwIfAborted();
    const child = spawn(
      SANDBOX_EXECUTABLE,
      ['-p', profile, launch.executable.path, ...options.args],
      {
        cwd: options.cwd ?? launch.scratch,
        env: { ...options.env, [NATIVE_CREDENTIAL_VARIABLE]: launch.credential },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const { stdin, stdout, stderr } = child;
    if (stdin === null || stdout === null || stderr === null) {
      child.kill('SIGKILL');
      throw refusal(launch.provider, 'the native process has no standard streams');
    }
    stderr.setEncoding('utf8');
    stderr.on('data', (text: string) => launch.onStderr?.(text));
    options.signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    const terminate = (): void => killProcessTree(child);
    launch.terminate.addEventListener('abort', terminate, { once: true });
    child.once('exit', () => launch.terminate.removeEventListener('abort', terminate));
    return {
      stdin,
      stdout,
      get killed() {
        return child.killed;
      },
      get exitCode() {
        return child.exitCode;
      },
      get signalCode() {
        return child.signalCode;
      },
      kill: (signal) => child.kill(signal),
      on: child.on.bind(child) as INativeSpawnedProcess['on'],
      once: child.once.bind(child) as INativeSpawnedProcess['once'],
      off: child.off.bind(child) as INativeSpawnedProcess['off'],
    };
  };
}
