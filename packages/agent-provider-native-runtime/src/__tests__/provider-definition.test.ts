import { credentialMustBeReference, ProviderError } from '@robota-sdk/agent-core';
import { ANTHROPIC_API_KEY_REQUIREMENT } from '@robota-sdk/agent-provider/anthropic/credentials';
import { describe, expect, it, vi } from 'vitest';

import { NativeRuntimeProvider } from '../native-runtime-provider.js';
import { createNativeRuntimeProviderDefinition } from '../provider-definition.js';

const PROFILE = {
  name: 'native-runtime',
  model: 'model',
  apiKey: 'token',
  apiKeyEnv: 'NATIVE_TEST_TOKEN',
};

/** The default options of a definition: a root and room for four conversations. */
const options = { maxLiveConnections: 4 } as const;

function onHost<T>(platform: NodeJS.Platform, run: () => T): T {
  const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  try {
    return run();
  } finally {
    spy.mockRestore();
  }
}

describe('the native-runtime provider definition', () => {
  it('builds a provider for a configured root', () => {
    const definition = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/owner/root',
    });
    const built = onHost('darwin', () => definition.createProvider(PROFILE));
    expect(built).toBeInstanceOf(NativeRuntimeProvider);
    expect((built as NativeRuntimeProvider).validateConfig()).toBe(true);
    // Neither a restart directory nor a credential reference makes it restartable.
    expect(built.continuation.mode).toBe('live');
  });

  it.each([
    ['an OAuth reference', { apiKeyEnv: 'CLAUDE_CODE_OAUTH_TOKEN' }],
    ['a refresh reference', { apiKeyEnv: 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN' }],
    ['a subscription token', { apiKey: ['sk', 'ant', 'oat01', 'fixture'].join('-') }],
    [
      'a padded token resolved from a host key reference',
      {
        apiKey: ['  SK', 'ANT', 'OAT01', 'fixture  '].join('-'),
        apiKeyEnv: undefined,
        apiKeyRef: { service: 'store', account: 'account' },
      },
    ],
  ] as const)('refuses %s with only the public recovery message', (_case, credentials) => {
    const definition = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/owner/root',
    });
    expect(() =>
      onHost('darwin', () => definition.createProvider({ ...PROFILE, ...credentials })),
    ).toThrow(new ProviderError(ANTHROPIC_API_KEY_REQUIREMENT.incompatible.message, PROFILE.name));
  });

  it('treats a host account name as distinct from an environment variable', () => {
    const definition = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/owner/root',
    });
    const built = onHost('darwin', () =>
      definition.createProvider({
        ...PROFILE,
        apiKeyEnv: undefined,
        apiKeyRef: { service: 'store', account: 'CLAUDE_CODE_OAUTH_TOKEN' },
      }),
    );
    expect((built as NativeRuntimeProvider).validateConfig()).toBe(true);
  });

  it('declares its execution kind and that its credential is held as a reference', () => {
    const definition = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/owner/root',
    });
    expect(definition.executionKind).toBe('managed-run');
    expect(definition.credentialRequirement).toMatchObject({
      anyOf: ['apiKey'],
      held: 'reference',
      incompatible: { message: expect.stringMatching(/Console API key.*Claude Code/u) },
    });
    expect(credentialMustBeReference(definition)).toBe(true);
  });

  it('is restartable only when the host gives it a directory per connection', () => {
    const definition = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/owner/root',
      restartStorage: () => ({ directory: '/state/connection', stateRoot: '/state' }),
    });
    expect(onHost('darwin', () => definition.createProvider(PROFILE)).continuation.mode).toBe(
      'restartable',
    );
  });

  it('refuses a missing or blank root with the fact, then the entry hint, and names no host variable itself', () => {
    for (const nativeRoot of [undefined, ' ']) {
      const hinted = createNativeRuntimeProviderDefinition({
        ...options,
        nativeRoot,
        hints: { missingRoot: 'pass the entry flag' },
      });
      expect(() => onHost('darwin', () => hinted.createProvider(PROFILE))).toThrow(
        'no native runtime install root is configured; pass the entry flag',
      );
      const bare = createNativeRuntimeProviderDefinition({ ...options, nativeRoot });
      let message = '';
      try {
        onHost('darwin', () => bare.createProvider(PROFILE));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('no native runtime install root is configured');
      expect(message).not.toMatch(/NATIVE_RUNTIME|;/u);
    }
  });

  it.each(['linux', 'win32'] as const)(
    'reports unavailable isolation when selected on %s',
    (host) => {
      const definition = createNativeRuntimeProviderDefinition({
        ...options,
        nativeRoot: '/owner/root',
      });
      expect(() => onHost(host, () => definition.createProvider(PROFILE))).toThrow(
        `no supported process sandbox exists on ${host}`,
      );
    },
  );

  it('refuses a loopback profile without a host grant', () => {
    const definition = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/owner/root',
    });
    expect(() =>
      onHost('darwin', () =>
        definition.createProvider({ ...PROFILE, baseURL: 'http://127.0.0.1:4100' }),
      ),
    ).toThrow('the native model service requires');
  });

  it('uses the fixture credential only for the exact referenced endpoint', () => {
    const endpoint = 'http://127.0.0.1:4100/';
    const credentialEnv = 'OWNER_NATIVE_FIXTURE_TOKEN';
    const fixture = createNativeRuntimeProviderDefinition({
      ...options,
      nativeRoot: '/fixture/runtime',
      loopbackFixture: { endpoint, credential: 'synthetic-fixture-credential', credentialEnv },
    });
    const config = {
      name: 'native-runtime',
      model: 'fixture-model',
      baseURL: endpoint,
      apiKeyEnv: credentialEnv,
    };
    expect(fixture.credentialRequirement).toBeUndefined();
    expect(fixture.requiresApiKey).toBeUndefined();
    expect(fixture.executionKind).toBe('managed-run');
    const built = onHost('darwin', () => fixture.createProvider(config));
    expect((built as NativeRuntimeProvider).validateConfig()).toBe(true);
    for (const override of [
      { baseURL: 'http://127.0.0.1:4100' },
      { baseURL: 'http://127.0.0.1:4101/' },
      { baseURL: 'https://api.anthropic.com/' },
      { apiKeyEnv: 'OTHER_FIXTURE_TOKEN' },
      { apiKey: 'a-generic-resolver-value' },
      { apiKeyRef: { service: 'fixture-service', account: 'fixture-account' } },
    ])
      expect(() =>
        onHost('darwin', () => fixture.createProvider({ ...config, ...override })),
      ).toThrow('the native fixture requires its exact endpoint');
  });
});
