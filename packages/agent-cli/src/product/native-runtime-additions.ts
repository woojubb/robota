import { createNativeRuntimeProviderDefinition } from '@robota-sdk/agent-provider-native-runtime';

import { NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV } from './command-environment.js';

import type { IProviderAdditions } from './provider-definitions.js';

/** The variable naming the install root of the local native runtime. */
export const NATIVE_RUNTIME_ROOT_ENV = 'NATIVE_RUNTIME_ROOT';

/**
 * The native runtime as an opt-in provider: it exists only where an install root is configured, and
 * the root travels to every child and restart so they rebuild the same definition.
 */
export const nativeRuntimeProviderAdditions: IProviderAdditions = {
  definitions: ({ environment, sessionStorage }) => {
    const nativeRoot = environment[NATIVE_RUNTIME_ROOT_ENV];
    if (!nativeRoot?.trim()) return [];
    return [
      createNativeRuntimeProviderDefinition({
        nativeRoot,
        reservedCredentialEnv: NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV,
        ...(sessionStorage === undefined ? {} : { restartStorage: sessionStorage }),
      }),
    ];
  },
  childEnvironment: [NATIVE_RUNTIME_ROOT_ENV],
};
