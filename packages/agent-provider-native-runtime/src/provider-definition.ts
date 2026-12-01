import type { IManagedRunProvider, IProviderDefinition } from '@robota-sdk/agent-core';

import { assertSandboxAvailable, isLoopbackDestination } from './native-process.js';
import { verifyInstallRoot } from './native-root.js';
import { refusal } from './refusal.js';
import {
  NativeRuntimeProvider,
  type INativeRuntimeProviderOptions,
} from './native-runtime-provider.js';

/** The provider profile `type` that selects the native runtime. */
export const NATIVE_RUNTIME_PROVIDER_TYPE = 'native-runtime';
const LOOPBACK_TOKEN_ENV = 'NATIVE_RUNTIME_LOOPBACK_TOKEN';

interface INativeRuntimeProviderDefinition extends IProviderDefinition<IManagedRunProvider> {
  assertInstalled(profile: string): void;
}

/**
 * The definition a local host adds to its own provider registry. The profile holds a credential
 * reference (`apiKey: "$ENV:NAME"` or `apiKeyRef`), which the host resolves for this provider only;
 * the provider reads no environment of its own, so nothing else decides where the credential goes.
 * The install root and an optional loopback test endpoint are explicit host choices. A profile
 * can use that endpoint only with the dedicated loopback credential reference.
 */
export function createNativeRuntimeProviderDefinition(
  options: Pick<
    INativeRuntimeProviderOptions,
    'nativeRoot' | 'network' | 'scratchRoot' | 'onStderr' | 'restartStorage'
  > & {
    readonly loopbackEndpoint?: string;
  },
): INativeRuntimeProviderDefinition {
  const assertSupportedRoot = (profile: string): string => {
    assertSandboxAvailable(profile);
    if (process.versions.bun !== undefined)
      throw refusal(profile, 'use the Node CLI from npm to load the external native SDK');
    if (options.nativeRoot === undefined || options.nativeRoot.trim() === '')
      throw refusal(profile, 'set NATIVE_RUNTIME_ROOT to the installed native runtime directory');
    return options.nativeRoot;
  };
  return {
    type: NATIVE_RUNTIME_PROVIDER_TYPE,
    displayName: 'Native runtime',
    description:
      'Runs the pinned local native agent runtime using an environment credential reference.',
    category: 'cloud-paid',
    requiresApiKey: true,
    connectionMethods: ['api-key'],
    setupSteps: [{ key: 'model', title: 'Native runtime model', required: true }],
    destinationEnvironment: [],
    assertInstalled: (profile) => {
      verifyInstallRoot(profile, assertSupportedRoot(profile));
    },
    createProvider: (config) => {
      assertSupportedRoot(config.name);
      if (!config.apiKeyEnv && config.apiKeyRef === undefined)
        throw refusal(config.name, 'configure a credential reference using $ENV:VARIABLE_NAME');
      const loopback = isLoopbackDestination(config.baseURL);
      const dedicatedToken = config.apiKeyEnv === LOOPBACK_TOKEN_ENV;
      if (loopback) {
        if (
          config.baseURL !== options.loopbackEndpoint ||
          !dedicatedToken ||
          config.apiKeyRef !== undefined
        )
          throw refusal(
            config.name,
            'loopback requires the exact host endpoint and the $ENV:NATIVE_RUNTIME_LOOPBACK_TOKEN credential reference',
          );
      } else if (dedicatedToken) {
        throw refusal(
          config.name,
          'the loopback credential requires the host-approved loopback endpoint',
        );
      }
      return new NativeRuntimeProvider({
        ...options,
        network: loopback ? 'loopback' : (options.network ?? 'model-service'),
        name: config.name,
        credential: config.apiKey,
        credentialReference: config.apiKeyRef
          ? ['key-reference', config.apiKeyRef.service, config.apiKeyRef.account]
          : ['environment-reference', config.apiKeyEnv!],
        ...(config.baseURL !== undefined ? { baseURL: config.baseURL } : {}),
      });
    },
  };
}
