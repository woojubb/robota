import {
  KeyHolder,
  createKeyringFileStore,
  holdsNoReadKey,
  startSecureRuntimeOrExit as startLocalSecureRuntimeOrExit,
  unlocksAtTerminal,
} from '@robota-sdk/agent-local-host';

import { productSecureMode, useProductKeyHolder } from '../product/session-sealing.js';
import { userPaths } from '../product/user-paths.js';
import { optionArgv } from '../utils/option-argv.js';
import {
  denyDebuggerAttachForReadKeys,
  refuseReadKeysWhileDebuggable,
} from '../secure/debugger-attach.js';
import { processSurfaceOf } from './process-surface.js';

import type { IRuntimeIdentity } from '@robota-sdk/agent-keyring';
import type { ISecureServeRuntime } from '@robota-sdk/agent-local-host';
import type { ICliRuntimeContext } from '../product/runtime-context.js';

function hasFlag(options: readonly string[], flag: string): boolean {
  return options.some((argument) => argument === flag || argument.startsWith(`${flag}=`));
}

/**
 * Checks this process's spawner pair against the secure mode of its state root, and gives a secure
 * runtime the key holder its stores seal with, registered as this product's sealing. The options
 * are those before the first `--`, and the option names that say a launch is supervised or serves
 * are this CLI's own.
 */
export function startSecureRuntimeOrExit(
  runtime: ICliRuntimeContext,
  argv: readonly string[],
  identity: IRuntimeIdentity | undefined,
): ISecureServeRuntime | undefined {
  const options = optionArgv(argv);
  const started = startLocalSecureRuntimeOrExit(
    {
      secure: productSecureMode(runtime),
      options,
      supervised: hasFlag(options, '--supervised-session-id'),
      serve: hasFlag(options, '--serve'),
      keyring: { path: userPaths(runtime).keyring, root: runtime.layout.userRoot },
    },
    identity,
  );
  if (started !== undefined) {
    // An owner hands this runtime read keys later; the refusal of debugger attach comes first.
    denyDebuggerAttachForReadKeys({
      environment: runtime.environment,
      envPrefix: runtime.config.identity.envPrefix,
    });
    refuseReadKeysWhileDebuggable(started.holder);
    useProductKeyHolder(runtime, started.holder);
  }
  return started;
}

/**
 * Gives a process that runs as its own — print mode, `acp`, MCP over stdio, and the terminal — the
 * locked key holder its stores seal with: it holds the sealing public key from the keyring file and
 * no read key, so what it writes opens only for the owner. The first three never unlock, which the
 * secure table says, so nothing they run, or the program that started them, can ask for a secret; the
 * terminal is the one surface a person can unlock, and only at the terminal itself, through the
 * unlock gate the composition builds for it alone. Registered before the first workspace
 * composition, which builds a session store.
 *
 * A supervised runtime has its holder already; a command and every other invocation get none here.
 * When the keyring file cannot be read there is no key to seal to, so none is registered and the
 * stores refuse as they do for any process without a holder; there is no plaintext fallback.
 */
export function registerLockedKeyHolder(
  runtime: ICliRuntimeContext,
  argv: readonly string[],
  secureRuntime: ISecureServeRuntime | undefined,
): KeyHolder | undefined {
  if (secureRuntime !== undefined || !productSecureMode(runtime)) return undefined;
  const surface = processSurfaceOf(argv, runtime.config.identity.cliName);
  if (surface === undefined || !(holdsNoReadKey(surface) || unlocksAtTerminal(surface))) {
    return undefined;
  }
  const holder = new KeyHolder({
    store: createKeyringFileStore({
      path: userPaths(runtime).keyring,
      root: runtime.layout.userRoot,
    }),
  });
  try {
    holder.sealingPublicKey();
  } catch {
    // allow-fallback: without a readable sealing key nothing could be sealed; the stores refuse this process, which is the closed outcome
    return undefined;
  }
  // Only the terminal can ever unlock; the surfaces that hold no read key keep their debuggability.
  if (unlocksAtTerminal(surface)) {
    denyDebuggerAttachForReadKeys({
      environment: runtime.environment,
      envPrefix: runtime.config.identity.envPrefix,
    });
    refuseReadKeysWhileDebuggable(holder);
  }
  useProductKeyHolder(runtime, holder);
  return holder;
}
