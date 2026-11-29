/**
 * Install the pinned native runtime into an owner-local root outside the repository, then verify it.
 *
 *   pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>
 *
 * The root receives this package's committed manifest and lockfile and is installed with `npm ci`,
 * which checks every downloaded package against the registry integrity the lockfile pins and runs
 * no install scripts. The result is then verified the way the provider verifies it before each
 * turn: the installed records, the SDK version and the executable's pinned checksum.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { PINNED_NATIVE_RUNTIME } from './native-executable.js';
import {
  BRIDGE_FILE,
  BRIDGE_SOURCE,
  INSTALL_LOCK,
  INSTALL_MANIFEST,
  assertOwnerOnlyDirectory,
  loadNativeRuntime,
} from './native-root.js';

const PROVIDER = 'native-runtime';

function requestedRoot(argv: readonly string[]): string | undefined {
  for (const [index, argument] of argv.entries()) {
    if (argument === '--root') return argv[index + 1];
    if (argument.startsWith('--root=')) return argument.slice('--root='.length);
  }
  return process.env['NATIVE_RUNTIME_ROOT'];
}

/**
 * The npm child gets the caller's environment without the package-manager settings a workspace
 * script runner exports, so the install reads only the root's manifest and lockfile.
 */
function npmEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^npm_(?:config|package|lifecycle)_/iu.test(name),
    ),
  );
}

async function main(): Promise<number> {
  const requested = requestedRoot(process.argv.slice(2));
  if (requested === undefined || requested.trim() === '') {
    process.stderr.write(
      'Usage: install-native-runtime --root <dir> (or NATIVE_RUNTIME_ROOT=<dir>)\n',
    );
    return 2;
  }
  const root = resolve(requested);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  assertOwnerOnlyDirectory(PROVIDER, root);
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(INSTALL_MANIFEST, null, 2)}\n`);
  writeFileSync(join(root, 'package-lock.json'), `${JSON.stringify(INSTALL_LOCK, null, 2)}\n`);
  writeFileSync(join(root, BRIDGE_FILE), BRIDGE_SOURCE);
  const install = spawnSync(
    'npm',
    ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--include=optional'],
    { cwd: root, env: npmEnvironment(), stdio: 'inherit' },
  );
  if (install.status !== 0) {
    process.stderr.write(`npm ci failed in ${root}\n`);
    return 1;
  }
  const runtime = await loadNativeRuntime(PROVIDER, root);
  process.stdout.write(
    [
      `Installed and verified the native runtime in ${runtime.root}`,
      `  SDK ${PINNED_NATIVE_RUNTIME.sdkVersion}, executable ${runtime.executable.version} (${runtime.executable.platform})`,
      `  executable sha256 ${runtime.executable.sha256}`,
      '',
    ].join('\n'),
  );
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
