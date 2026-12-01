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

export interface INativeRuntimeLoopbackFixture {
  readonly endpoint: string;
  readonly credential: string;
  readonly credentialEnv: string;
}

interface INativeRuntimeProviderDefinition extends IProviderDefinition<IManagedRunProvider> {
  assertInstalled(profile: string): void;
}

/**
 * The definition a local host adds to its own provider registry. The profile holds a credential
 * reference (`apiKey: "$ENV:NAME"` or `apiKeyRef`), which the host resolves for this provider only;
 * the provider reads no environment of its own, so nothing else decides where the credential goes.
 * An owner-local test entry may supply a fixture credential separately from provider settings.
 * Its definition only builds the fixture profile with the exact endpoint and reference.
 */
export function createNativeRuntimeProviderDefinition(
  options: Pick<
    INativeRuntimeProviderOptions,
    'nativeRoot' | 'scratchRoot' | 'onStderr' | 'restartStorage'
  > & {
    readonly loopbackFixture?: INativeRuntimeLoopbackFixture;
    readonly reservedCredentialEnv?: string;
  },
): INativeRuntimeProviderDefinition {
  const { loopbackFixture, reservedCredentialEnv, ...providerOptions } = options;
  if (
    loopbackFixture !== undefined &&
    (!isLoopbackDestination(loopbackFixture.endpoint) ||
      loopbackFixture.credential.length === 0 ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(loopbackFixture.credentialEnv))
  )
    throw refusal(
      NATIVE_RUNTIME_PROVIDER_TYPE,
      'the native loopback fixture requires an HTTP loopback IP root and a dedicated credential',
    );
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
    // The fixture's credential is held by the private entry, outside the provider environment.
    ...(loopbackFixture === undefined ? { requiresApiKey: true } : {}),
    connectionMethods: ['api-key'],
    setupSteps: [{ key: 'model', title: 'Native runtime model', required: true }],
    destinationEnvironment: [],
    assertInstalled: (profile) => {
      verifyInstallRoot(profile, assertSupportedRoot(profile));
    },
    createProvider: (config) => {
      assertSupportedRoot(config.name);
      if (loopbackFixture !== undefined) {
        if (
          config.baseURL !== loopbackFixture.endpoint ||
          config.apiKeyEnv !== loopbackFixture.credentialEnv ||
          config.apiKeyRef !== undefined ||
          config.apiKey !== undefined
        )
          throw refusal(
            config.name,
            'the native fixture requires its exact endpoint and dedicated environment reference',
          );
      } else {
        if (reservedCredentialEnv !== undefined && config.apiKeyEnv === reservedCredentialEnv)
          throw refusal(
            config.name,
            'the loopback credential is reserved for the owner-local native fixture',
          );
        if (!config.apiKeyEnv && config.apiKeyRef === undefined)
          throw refusal(config.name, 'configure a credential reference using $ENV:VARIABLE_NAME');
      }
      return new NativeRuntimeProvider({
        ...providerOptions,
        network: loopbackFixture === undefined ? 'model-service' : 'loopback',
        name: config.name,
        credential: loopbackFixture?.credential ?? config.apiKey,
        credentialReference: config.apiKeyRef
          ? ['key-reference', config.apiKeyRef.service, config.apiKeyRef.account]
          : ['environment-reference', config.apiKeyEnv!],
        ...(config.baseURL !== undefined ? { baseURL: config.baseURL } : {}),
      });
    },
  };
}
