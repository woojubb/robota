import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

import { readHostedRuntimeConfig } from '../hosted/hosted-runtime-config.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';
import { writeErrorLine } from '../terminal-output/for-person.js';
import { withoutProductEnvironment } from './process-environment.js';
import { assertProductConversationLaunch } from './session-sealing.js';

const INSTALL = 'Use the Claude Code native installer for your account, then try again.';

/** A workspace can put a different program first on PATH. Only follow the native install layout. */
function installedProgram(): string {
  try {
    const home = homedir();
    if (isAbsolute(home)) {
      const local = join(realpathSync(home), '.local');
      const launcher = join(local, 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
      const target = realpathSync(launcher);
      if (target === launcher || dirname(target) === join(local, 'share', 'claude', 'versions'))
        return target;
    }
  } catch {
    // An absent or inaccessible installation needs the same remedy.
  }
  throw new Error(INSTALL);
}

/** Only the local executable hands over its terminal. No profile, session or tool bridge is opened. */
export function runDirectRuntime(): void {
  try {
    const runtime = resolveCliRuntimeContext({});
    assertProductConversationLaunch(runtime, process.argv);
    if (readHostedRuntimeConfig(runtime.environment) !== undefined)
      throw new Error('Hosted runtime admission refused: a direct session needs a local terminal.');
    const result = spawnSync(installedProgram(), process.argv.slice(3), {
      stdio: 'inherit',
      shell: false,
      env: withoutProductEnvironment(runtime, process.env),
    });
    if (result.error) throw new Error(INSTALL);
    process.exitCode = result.status ?? (result.signal ? 128 + constants.signals[result.signal] : 1);
  } catch (error) {
    writeErrorLine(error instanceof Error ? error.message : INSTALL);
    process.exitCode = 1;
  }
}
