import type { IManagedRunProvider, IProviderDefinition } from '@robota-sdk/agent-core';
import { ANTHROPIC_API_KEY_REQUIREMENT } from '@robota-sdk/agent-provider/anthropic/credentials';

import { assertSandboxAvailable, isLoopbackDestination } from './native-process.js';
import { refusal } from './refusal.js';
import { NativeRuntimeProvider } from './native-runtime-provider.js';

import type { IRefusalHints } from './native-root.js';
import type { TNativeRestartStorage } from './native-restart.js';

/** The provider profile `type` that selects the native runtime. */
export const NATIVE_RUNTIME_PROVIDER_TYPE = 'native-runtime';

export interface INativeRuntimeLoopbackFixture {
  readonly endpoint: string;
  readonly credential: string;
  readonly credentialEnv: string;
}

export interface INativeRuntimeDefinitionOptions {
  readonly nativeRoot: string | undefined;
  /** How many conversations may hold a native process at once; a further one is refused in prepare and nobody is evicted. */
  readonly maxLiveConnections: number;
  /** The private directory of one connection, from the store that owns the session's journal, and the state root the sandbox denies. Absent: continuation 'live', never 'restartable'. */
  readonly restartStorage?: TNativeRestartStorage;
  readonly scratchRoot?: string;
  readonly onStderr?: (text: string) => void;
  readonly loopbackFixture?: INativeRuntimeLoopbackFixture;
  /** The host's own words appended to a refusal that an install root is missing or unverified. */
  readonly hints?: IRefusalHints;
}

/**
 * The definition a local host adds to its own provider registry. The profile holds a credential
 * reference (`apiKey: "$ENV:NAME"` or `apiKeyRef`), which the host resolves for this provider only;
 * the provider reads no environment of its own, so nothing else decides where the credential goes.
 * An owner-local test entry may supply a fixture credential separately from provider settings.
 * Its definition only builds the fixture profile with the exact endpoint and reference. The
 * definition's refusals state the fact; `hints` are the entry's own words for how to name or
 * install the root, appended to the refusals for a missing or uninstalled one.
 */
export function createNativeRuntimeProviderDefinition(
  options: INativeRuntimeDefinitionOptions,
): IProviderDefinition<IManagedRunProvider> {
  const { loopbackFixture, ...providerOptions } = options;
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
      throw refusal(
        profile,
        `no native runtime install root is configured${
          options.hints?.missingRoot === undefined ? '' : `; ${options.hints.missingRoot}`
        }`,
      );
    return options.nativeRoot;
  };
  return {
    type: NATIVE_RUNTIME_PROVIDER_TYPE,
    displayName: 'Native runtime',
    description:
      'Runs the pinned local native agent runtime with your own model API key reference.',
    category: 'cloud-paid',
    executionKind: 'managed-run',
    // The fixture's credential is held by the private entry, outside the provider environment.
    ...(loopbackFixture === undefined
      ? { credentialRequirement: { ...ANTHROPIC_API_KEY_REQUIREMENT, held: 'reference' } }
      : {}),
    connectionMethods: ['api-key'],
    setupSteps: [{ key: 'model', title: 'Native runtime model', required: true }],
    destinationEnvironment: [],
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
