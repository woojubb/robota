import { openSessionOwner, type TOpenSessionOwner } from './session-owner.js';
import { acquireSupervisedDaemonStartLock, canonicalDirectory } from '@robota-sdk/agent-local-host';
import { launchCertifiedRuntime } from './certified-runtime-launch.js';
import { resolveSupervisedDirectory } from './supervised-session-control.js';

import type { ISupervisedLaunchOptions } from './supervised-session-launch.js';

/** Open the owner at the terminal before a background runtime is started and certified. */
export async function startSecureBackground(cwd: string, options: Pick<ISupervisedLaunchOptions, 'productRuntime' | 'env' | 'root' | 'name' | 'restricted'> & {
  readonly openOwner?: TOpenSessionOwner;
  readonly launch?: typeof launchCertifiedRuntime;
  readonly lock?: typeof acquireSupervisedDaemonStartLock;
}): Promise<{ readonly id: string; readonly generation: string }> {
  const runtime = options.productRuntime;
  const root = options.root ?? resolveSupervisedDirectory(runtime);
  const owner = await openSessionOwner(runtime, 'start a secure background session', options.openOwner);
  if (owner === undefined) throw new Error(`Not started: secure mode needs an unlock. Ask the user to run: ${runtime.vocabulary.cliName} session start --background`);
  try {
    const release = await (options.lock ?? acquireSupervisedDaemonStartLock)(canonicalDirectory(cwd), root, { removalHint: `${runtime.vocabulary.cliName} daemon clear-start-lock` });
    try {
      return await (options.launch ?? launchCertifiedRuntime)(cwd, {
        productRuntime: runtime, root, handover: owner,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.restricted ? { restricted: true } : {}),
      });
    } finally { release(); }
  } finally { owner.dispose(); }
}
