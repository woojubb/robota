import { describe, expect, it, vi } from 'vitest';

import { createNativeRuntimeProviderDefinition } from '../provider-definition.js';

const PROFILE = {
  name: 'native-runtime',
  model: 'model',
  apiKey: 'token',
  apiKeyEnv: 'NATIVE_TEST_TOKEN',
};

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
    const definition = createNativeRuntimeProviderDefinition({ nativeRoot: '/owner/root' });
    expect(onHost('darwin', () => definition.createProvider(PROFILE).validateConfig())).toBe(true);
  });

  it('refuses a missing or blank root with the fact, then the entry hint, and names no host variable itself', () => {
    for (const nativeRoot of [undefined, ' ']) {
      const hinted = createNativeRuntimeProviderDefinition({
        nativeRoot,
        refusalHints: { missingRoot: 'pass the entry flag' },
      });
      expect(() => onHost('darwin', () => hinted.createProvider(PROFILE))).toThrow(
        'no native runtime install root is configured; pass the entry flag',
      );
      const bare = createNativeRuntimeProviderDefinition({ nativeRoot });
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
      const definition = createNativeRuntimeProviderDefinition({ nativeRoot: '/owner/root' });
      expect(() => onHost(host, () => definition.createProvider(PROFILE))).toThrow(
        `no supported process sandbox exists on ${host}`,
      );
    },
  );

  it('refuses a loopback profile without a host grant', () => {
    const definition = createNativeRuntimeProviderDefinition({ nativeRoot: '/owner/root' });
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
      nativeRoot: '/fixture/runtime',
      loopbackFixture: { endpoint, credential: 'synthetic-fixture-credential', credentialEnv },
    });
    const config = {
      name: 'native-runtime',
      model: 'fixture-model',
      baseURL: endpoint,
      apiKeyEnv: credentialEnv,
    };
    expect(fixture.requiresApiKey).toBeUndefined();
    expect(onHost('darwin', () => fixture.createProvider(config).validateConfig())).toBe(true);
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
