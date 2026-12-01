import type { IManagedRunProvider, IProviderDefinition } from '@robota-sdk/agent-core';

import { assertSandboxAvailable, isLoopbackDestination } from './native-process.js';
import { refusal } from './refusal.js';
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
 * The install root is the host's explicit choice, never discovered. A profile whose base URL is on
 * this machine confines the native process to loopback unless the host chose a network itself.
 */
export function createNativeRuntimeProviderDefinition(
  options: Pick<
    INativeRuntimeProviderOptions,
    'nativeRoot' | 'network' | 'scratchRoot' | 'onStderr'
  >,
): IProviderDefinition<IManagedRunProvider> {
  return {
    type: NATIVE_RUNTIME_PROVIDER_TYPE,
    displayName: 'Native runtime',
    description:
      'Runs the pinned local native agent runtime as a managed run under the host journal.',
    category: 'cloud-paid',
    requiresApiKey: true,
    setupSteps: [
      { key: 'model', title: 'Native runtime model', required: true },
      {
        key: 'apiKey',
        title: 'Credential reference ($ENV:VARIABLE_NAME)',
        required: true,
        masked: true,
      },
    ],
    destinationEnvironment: [],
    createProvider: (config) => {
      assertSandboxAvailable(config.name);
      if (process.versions.bun !== undefined)
        throw refusal(config.name, 'use the Node CLI from npm to load the external native SDK');
      if (options.nativeRoot === undefined || options.nativeRoot.trim() === '')
        throw refusal(
          config.name,
          'set NATIVE_RUNTIME_ROOT to the installed native runtime directory',
        );
      if (!config.apiKeyEnv && config.apiKeyRef === undefined)
        throw refusal(config.name, 'configure a credential reference using $ENV:VARIABLE_NAME');
      return new NativeRuntimeProvider({
        ...options,
        network:
          options.network ?? (isLoopbackDestination(config.baseURL) ? 'loopback' : 'model-service'),
        name: config.name,
        credential: config.apiKey,
        ...(config.baseURL !== undefined ? { baseURL: config.baseURL } : {}),
      });
    },
  };
}
