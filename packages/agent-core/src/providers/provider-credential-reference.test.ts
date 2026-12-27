import { describe, expect, it, vi } from 'vitest';
import { createProviderFromConfig, normalizeProviderConfig } from './provider-factory.js';

const reference = { service: 'robota.provider.openrouter', account: 'test-account' };

describe('host provider credential references', () => {
  it('retains the reference and never substitutes a default environment credential', () => {
    const config = normalizeProviderConfig(
      { name: 'openrouter', model: 'test-model', apiKeyRef: reference },
      [{ type: 'openrouter', defaults: { apiKey: '$ENV:OTHER_KEY' }, createProvider: vi.fn() }],
      () => 'unrelated-secret',
    );
    expect(config.apiKeyRef).toEqual(reference);
    expect(config.apiKey).toBeUndefined();
    expect(config.apiKeyEnv).toBeUndefined();
  });

  it('rejects conflicting key origins rather than selecting one silently', () => {
    expect(() =>
      normalizeProviderConfig(
        { name: 'openrouter', model: 'test-model', apiKeyRef: reference, apiKey: 'literal-secret' },
        [],
        () => undefined,
      ),
    ).toThrow(/credential/i);
  });

  it('requires host resolution before a synchronous provider can consume a reference', () => {
    const createProvider = vi.fn();
    expect(() =>
      createProviderFromConfig({ name: 'openrouter', model: 'test-model', apiKeyRef: reference }, [
        { type: 'openrouter', createProvider },
      ]),
    ).toThrow(/resolve|credential/i);
    expect(createProvider).not.toHaveBeenCalled();
  });
});

describe('provider-specific incompatible credentials', () => {
  const message = 'This provider needs a different kind of key.';
  const requirement = {
    anyOf: ['apiKey'],
    incompatible: { prefixes: ['session-', ''], environmentNames: ['SESSION_TOKEN', ''], message },
  } as const;
  const base = { name: 'test', model: 'test-model', apiKey: 'normal-key' };

  it.each([
    { apiKey: '  SeSsIoN-private', apiKeyEnv: 'CUSTOM' },
    { apiKey: 'session-private', apiKeyRef: reference },
    { apiKeyEnv: ' session_TOKEN ' },
    { apiKeyEnv: 'session-pasted-by-mistake' },
    { sourceEnvVar: 'SESSION_TOKEN' },
  ])('rejects incompatible credentials before construction with a fixed message', (config) => {
    const createProvider = vi.fn();
    expect(() =>
      createProviderFromConfig({ ...base, ...config }, [
        { type: 'test', credentialRequirement: requirement, createProvider },
      ]),
    ).toThrow(new Error(message));
    expect(createProvider).not.toHaveBeenCalled();
  });

  it('never looks up a token pasted in the variable name field', () => {
    const resolve = vi.fn();
    expect(() =>
      normalizeProviderConfig(
        { ...base, apiKey: '$ENV:session-pasted-by-mistake' },
        [{ type: 'test', credentialRequirement: requirement, createProvider: vi.fn() }],
        resolve,
      ),
    ).toThrow(new Error(message));
    expect(resolve).not.toHaveBeenCalled();
  });

  it('allows similar names and a matching substring in a regular key', () => {
    const config = { ...base, apiKeyEnv: 'SESSION_TOKEN_BACKUP', apiKey: 'key-session-private' };
    const createProvider = vi.fn().mockReturnValue({});
    createProviderFromConfig(config, [
      { type: 'test', credentialRequirement: requirement, createProvider },
    ]);
    expect(createProvider).toHaveBeenCalledWith(config);
  });
});
