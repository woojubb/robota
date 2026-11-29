import type { IManagedRunProvider, IProviderDefinition } from '@robota-sdk/agent-core';

import {
  NativeRuntimeProvider,
  type INativeRuntimeProviderOptions,
} from './native-runtime-provider.js';

/** The provider profile `type` that selects the native runtime. */
export const NATIVE_RUNTIME_PROVIDER_TYPE = 'native-runtime';

/**
 * The definition a local host adds to its own provider registry. The profile holds a credential
 * reference (`apiKey: "$ENV:NAME"` or `apiKeyRef`), which the host resolves for this provider only;
 * the provider reads no environment of its own, so nothing else decides where the credential goes.
 * The install root is the host's explicit choice, never discovered.
 */
export function createNativeRuntimeProviderDefinition(
  options: Pick<
    INativeRuntimeProviderOptions,
    'nativeRoot' | 'network' | 'scratchRoot' | 'onStderr'
  >,
): IProviderDefinition<IManagedRunProvider> {
  return {
    type: NATIVE_RUNTIME_PROVIDER_TYPE,
    displayName: 'Native runtime (private)',
    description:
      'Runs the pinned local native agent runtime as a managed run under the host journal.',
    category: 'cloud-paid',
    requiresApiKey: true,
    destinationEnvironment: [],
    createProvider: (config) =>
      new NativeRuntimeProvider({
        ...options,
        name: config.name,
        credential: config.apiKey,
        ...(config.baseURL !== undefined ? { baseURL: config.baseURL } : {}),
      }),
  };
}
