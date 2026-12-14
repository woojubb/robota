import { createNativeRuntimeProviderDefinition } from '@robota-sdk/agent-provider-native-runtime';

import type { IProviderAdditions } from './provider-additions.js';

/** The variable naming the install root of the local native runtime. */
export const NATIVE_RUNTIME_ROOT_ENV = 'NATIVE_RUNTIME_ROOT';

/** How many conversations of one process may hold a native process at once. */
const NATIVE_MAX_LIVE_CONNECTIONS = 4;

/**
 * The native runtime as an opt-in provider: it exists only where an install root is configured, and
 * the root travels to every child and restart so they rebuild the same definition.
 */
export const nativeRuntimeProviderAdditions: IProviderAdditions = {
  definitions: ({ environment, connectionDirectory }) => {
    const nativeRoot = environment[NATIVE_RUNTIME_ROOT_ENV];
    if (!nativeRoot?.trim()) return [];
    return [
      createNativeRuntimeProviderDefinition({
        nativeRoot,
        maxLiveConnections: NATIVE_MAX_LIVE_CONNECTIONS,
        hints: {
          missingRoot: `set ${NATIVE_RUNTIME_ROOT_ENV} to the installed native runtime directory`,
        },
        ...(connectionDirectory === undefined ? {} : { restartStorage: connectionDirectory }),
      }),
    ];
  },
  childEnvironment: [NATIVE_RUNTIME_ROOT_ENV],
};
