import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';

import {
  createNativeRuntimeProviderDefinition,
  type INativeRuntimeLoopbackFixture,
} from './provider-definition.js';
import type { INativeRestartStorage } from './native-restart.js';

import type { TProviderDefinition } from '@robota-sdk/agent-core';

/** The flag naming the install root; `NATIVE_RUNTIME_ROOT` when absent. */
export const NATIVE_ROOT_FLAG = '--native-root';

export interface INativeCliComposition {
  /** The process arguments the CLI parses: the native-root flag is this entry's, not the CLI's. */
  readonly argv: readonly string[];
  readonly providerDefinitions: readonly TProviderDefinition[];
}

/**
 * What the private entry hands the CLI: the built-in provider definitions plus the native-runtime
 * one, bound to the install root named on the command line or in the environment. A missing root
 * is not decided here: the provider refuses its first turn with the command that installs one.
 */
export function composeNativeCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  restartStorage?: INativeRestartStorage,
  loopbackFixture?: INativeRuntimeLoopbackFixture,
): INativeCliComposition {
  const rest: string[] = [];
  let nativeRoot: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? '';
    if (argument === NATIVE_ROOT_FLAG) {
      nativeRoot = argv[index + 1];
      index += 1;
    } else if (argument.startsWith(`${NATIVE_ROOT_FLAG}=`)) {
      nativeRoot = argument.slice(NATIVE_ROOT_FLAG.length + 1);
    } else rest.push(argument);
  }
  const root = nativeRoot ?? environment['NATIVE_RUNTIME_ROOT'];
  return {
    argv: rest,
    providerDefinitions: [
      ...createDefaultProviderDefinitions(),
      createNativeRuntimeProviderDefinition({
        nativeRoot: root === undefined || root.trim() === '' ? undefined : root,
        ...(restartStorage === undefined ? {} : { restartStorage }),
        ...(loopbackFixture === undefined ? {} : { loopbackFixture }),
        // The owner's own terminal is where a failed native start can be diagnosed.
        onStderr: (text) => process.stderr.write(`native-runtime: ${text}`),
      }),
    ],
  };
}
