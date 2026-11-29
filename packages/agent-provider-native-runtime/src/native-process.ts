import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import type { INativeSpawnOptions, INativeSpawnedProcess } from './native-sdk.js';

import { assertExecutableUnchanged, type IVerifiedExecutable } from './native-executable.js';
import { refusal } from './refusal.js';

/** The variable the native runtime reads its subscription token from. */
export const NATIVE_CREDENTIAL_VARIABLE = 'CLAUDE_CODE_OAUTH_TOKEN';
const SANDBOX_EXECUTABLE = '/usr/bin/sandbox-exec';

/**
 * Where the native process may connect: `loopback` reaches only this machine (the qualification's
 * simulated model API); `model-service` adds outbound HTTPS and name resolution for the real service.
 */
export type TNativeNetwork = 'loopback' | 'model-service';

const LOOPBACK_HOSTS = ['127.0.0.1', '[::1]', 'localhost'];

/** Whether `baseURL` names this machine, so the native process needs no other network. */
export function isLoopbackDestination(baseURL: string | undefined): boolean {
  if (baseURL === undefined || !URL.canParse(baseURL)) return false;
  return LOOPBACK_HOSTS.includes(new URL(baseURL).hostname);
}

/** The destination the credential is bound to; anything else is refused before a launch. */
export function checkedDestination(provider: string, baseURL: string | undefined): URL | undefined {
  if (baseURL === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw refusal(provider, 'the configured base URL is not a URL');
  }
  const loopback = LOOPBACK_HOSTS.includes(url.hostname);
  if (url.username !== '' || url.password !== '')
    throw refusal(provider, 'the configured base URL must not carry credentials');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw refusal(provider, 'the credential is sent only over HTTPS or to this machine');
  return url;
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
  readonly network: TNativeNetwork;
}): string {
  const executable = quote(input.executable);
  const scratch = quote(input.scratch);
  const hidden = `(subpath ${quote(input.home)}) (subpath ${quote(input.temporary)})`;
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
  readonly network: TNativeNetwork;
  /** Held only here and handed only to the child's environment. */
  readonly credential: string;
  readonly onStderr?: (text: string) => void;
}

/** The platforms this provider can confine the native process on. */
export function assertSandboxAvailable(provider: string): void {
  if (process.platform !== 'darwin')
    throw refusal(provider, `no supported process sandbox exists on ${process.platform}`);
}

/**
 * The SDK's process launcher, replaced so the only program it can start is the verified
 * executable, inside the sandbox, with the credential added to that one environment.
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
    network: launch.network,
  });
  return (options) => {
    if (options.command !== launch.executable.path)
      throw refusal(
        launch.provider,
        'the native SDK asked to start a program other than the verified executable',
      );
    assertExecutableUnchanged(launch.provider, launch.executable);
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
