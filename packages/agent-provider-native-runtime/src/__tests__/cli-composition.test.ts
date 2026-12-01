import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';
import { describe, expect, it, vi } from 'vitest';

import { composeNativeCli } from '../cli-composition.js';
import { isLoopbackDestination } from '../native-process.js';
import { NATIVE_RUNTIME_PROVIDER_TYPE } from '../provider-definition.js';

const PROFILE = {
  name: 'native-runtime',
  model: 'model',
  apiKey: 'token',
  apiKeyEnv: 'NATIVE_TEST_TOKEN',
};

describe('the private CLI entry composition', () => {
  it('takes the install root flag out of the arguments the CLI parses', () => {
    const argv = ['node', 'entry', '--native-root', '/owner/root', '--serve', '--native-root=/x'];
    expect(composeNativeCli(argv, {}).argv).toEqual(['node', 'entry', '--serve']);
  });

  it('adds the native-runtime definition to the built-in ones', () => {
    const { providerDefinitions } = composeNativeCli(['node', 'entry'], {});
    const builtIn = createDefaultProviderDefinitions().map((definition) => definition.type);
    expect(providerDefinitions.map((definition) => definition.type)).toEqual([
      ...builtIn,
      NATIVE_RUNTIME_PROVIDER_TYPE,
    ]);
  });

  it('binds the provider to the flag or environment and refuses when both are absent', () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    const native = (argv: string[], environment: Record<string, string>) =>
      composeNativeCli(argv, environment).providerDefinitions.at(-1)?.createProvider(PROFILE);
    try {
      expect(native(['--native-root', '/flag'], {})?.validateConfig()).toBe(true);
      expect(native([], { NATIVE_RUNTIME_ROOT: '/environment' })?.validateConfig()).toBe(true);
      expect(() => native([], {})).toThrow('set NATIVE_RUNTIME_ROOT');
      expect(() => native([], { NATIVE_RUNTIME_ROOT: ' ' })).toThrow('set NATIVE_RUNTIME_ROOT');
    } finally {
      platform.mockRestore();
    }
  });

  it.each(['linux', 'win32'] as const)(
    'reports unavailable isolation when selected on %s',
    (host) => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue(host);
      try {
        const { providerDefinitions } = composeNativeCli(['node', 'entry'], {});
        const native = providerDefinitions.find(
          ({ type }) => type === NATIVE_RUNTIME_PROVIDER_TYPE,
        );
        expect(() => native?.createProvider(PROFILE)).toThrow(
          `no supported process sandbox exists on ${host}`,
        );
      } finally {
        platform.mockRestore();
      }
    },
  );

  it('recognizes a base URL on this machine, which needs no other network', () => {
    expect(isLoopbackDestination('http://127.0.0.1:4100')).toBe(true);
    expect(isLoopbackDestination('http://localhost:4100/v1')).toBe(true);
    expect(isLoopbackDestination('https://api.example.com')).toBe(false);
    expect(isLoopbackDestination(undefined)).toBe(false);
    expect(isLoopbackDestination('not a url')).toBe(false);
  });
});
