import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema } from '../../../config/config-types.js';
import { mergeSettings as mergeGeneralSettings } from '../../../config/config-merge.js';
import {
  buildProviderSetupPatch,
  getProviderProfileCredentialMismatch,
} from '../provider-settings.js';
import { mergeSettings, resolveActiveProvider } from '../provider-merge.js';
import { buildProviderProfilesSnapshot } from '../provider-profile-summary.js';
import { applyProviderConfiguration } from '../provider-configuration.js';
import { checkSettingsDocument } from '../settings-check.js';
import { testProviderProfileCommand } from '../provider-command-probe.js';

const reference = { service: 'robota.provider.openrouter', account: 'test-account' };
const definitions = [{ type: 'openrouter', requiresApiKey: true, createProvider: vi.fn() }];
const profile = {
  type: 'openrouter',
  model: 'test-model',
  baseURL: 'https://openrouter.ai/api/v1',
  apiKeyRef: reference,
};

describe('provider credential compatibility', () => {
  const message = 'Use a developer key for this connection.';
  const providerDefinitions = [
    {
      type: 'service',
      createProvider: vi.fn(),
      credentialRequirement: {
        anyOf: ['apiKey'],
        incompatible: { environmentNames: ['SESSION_TOKEN'], prefixes: ['session-'], message },
      },
    },
  ] as const;
  const input = { profile: 'work', type: 'service', model: 'm', setCurrent: true };

  it.each([
    { apiKeyEnv: 'SESSION_TOKEN' },
    { apiKey: '$ENV:SESSION_TOKEN' },
    { apiKeyEnv: 'session-pasted' },
    { apiKey: '$ENV:session-pasted' },
    { apiKeyEnv: 'CUSTOM_KEY' },
    { apiKey: 'session-private' },
  ])('rejects an incompatible credential before writing settings (case %#)', (credential) => {
    const env = vi.fn(() => 'session-private');
    const source = {
      kind: 'host',
      scope: 'user',
      displayName: 'user',
      read: () => undefined,
    } as const;
    const store = { ...source, source, read: () => ({}), write: vi.fn() };
    expect(() =>
      applyProviderConfiguration(store, { ...input, ...credential }, { providerDefinitions, env }),
    ).toThrow(new Error(message));
    expect(store.write).not.toHaveBeenCalled();
    expect(env).not.toHaveBeenCalledWith('SESSION_TOKEN');
    expect(env).not.toHaveBeenCalledWith('session-pasted');
  });

  it.each([
    { credential: { apiKey: '$ENV:session-pasted' }, resolved: {} },
    { credential: { apiKeyRef: reference }, resolved: { apiKey: 'session-private' } },
    {
      credential: { apiKeyRef: reference },
      resolved: { apiKey: 'opaque', apiKeyEnv: 'SESSION_TOKEN' },
    },
    {
      credential: { apiKeyRef: reference },
      resolved: { apiKey: 'opaque', sourceEnvVar: 'SESSION_TOKEN' },
    },
  ])(
    'refuses an incompatible credential before a probe without echoing it (case %#)',
    async ({ credential, resolved }) => {
      const probeProfile = vi.fn().mockResolvedValue({ ok: true, message: 'connected' });
      const result = await testProviderProfileCommand(
        'work',
        { work: { type: 'service', model: 'm', ...credential } },
        undefined,
        {
          providerDefinitions: [{ ...providerDefinitions[0], probeProfile }],
          settings: {
            readMergedSettings: vi.fn(),
            readTargetSettings: vi.fn(),
            writeTargetSettings: vi.fn(),
          },
          resolveCredential: async (config) => ({ ...config, ...resolved }),
        },
      );
      expect(result.success).toBe(false);
      expect(result.message).toBe(message);
      expect(probeProfile).not.toHaveBeenCalled();
    },
  );

  it('checks saved and default references without disclosing credentials or reading forbidden names', () => {
    const env = vi.fn(() => 'session-private');
    const profiles = {
      saved: { type: 'service', model: 'm', apiKey: '$ENV:CUSTOM_KEY' },
      fallback: { type: 'service', model: 'm' },
    };
    const registry = [{ ...providerDefinitions[0], defaults: { apiKey: '$ENV:SESSION_TOKEN' } }];
    for (const current of Object.values(profiles)) {
      expect(getProviderProfileCredentialMismatch(current, registry, env)).toBe(message);
    }
    for (const currentProvider of Object.keys(profiles)) {
      expect(checkSettingsDocument({ currentProvider, providers: profiles }, registry, env)).toBe(
        'incomplete',
      );
    }
    const summary = buildProviderProfilesSnapshot(profiles, 'saved', registry, undefined, env);
    expect(summary.profiles.map((p) => p.connectionState)).toEqual([
      'Key incompatible',
      'Key incompatible',
    ]);
    expect(JSON.stringify(summary)).not.toContain('session-private');
    expect(env).not.toHaveBeenCalledWith('SESSION_TOKEN');
  });

  it('leaves missing and host-held credentials to their respective setup paths', () => {
    const env = vi.fn();
    const hosted = { type: 'service', apiKeyRef: reference };
    const registry = [{ ...providerDefinitions[0], defaults: { apiKey: '$ENV:CUSTOM_KEY' } }];
    expect(getProviderProfileCredentialMismatch(hosted, registry, env)).toBeUndefined();
    expect(env).not.toHaveBeenCalled();
    expect(
      getProviderProfileCredentialMismatch({ type: 'service' }, registry, env),
    ).toBeUndefined();
    expect(env).toHaveBeenCalledWith('CUSTOM_KEY');
  });

  it('keeps an allowed custom reference intact without a plaintext warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const patch = buildProviderSetupPatch(
        { ...input, apiKey: '$ENV:CUSTOM_KEY' },
        { providerDefinitions, env: { CUSTOM_KEY: 'custom-value' } },
      );
      expect(patch.providers.work.apiKey).toBe('$ENV:CUSTOM_KEY');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('stored provider credential references', () => {
  it('persists references through schema parsing, setup and active profile resolution', () => {
    const parsed = SettingsSchema.parse({
      currentProvider: 'router',
      providers: { router: profile },
    });
    expect(parsed.providers?.router.apiKeyRef).toEqual(reference);
    const patch = buildProviderSetupPatch(
      { profile: 'router', type: 'openrouter', model: 'test-model', apiKeyRef: reference },
      { providerDefinitions: definitions },
    );
    expect(patch.providers.router.apiKeyRef).toEqual(reference);
    expect(patch.providers.router.apiKey).toBeUndefined();
    expect(resolveActiveProvider(parsed, undefined, definitions)?.apiKeyRef).toEqual(reference);
  });

  it('clears inherited stored credentials when another settings layer changes the endpoint', () => {
    const base = { providers: { router: profile } };
    const override = { providers: { router: { baseURL: 'https://different.example/v1' } } };
    expect(mergeSettings(base, override).providers?.router.apiKeyRef).toBeUndefined();
    expect(mergeGeneralSettings([base, override]).providers?.router.apiKeyRef).toBeUndefined();
  });

  it('clears an inherited reference when a layer explicitly selects an environment key', () => {
    const merged = mergeSettings(
      { providers: { router: profile } },
      { providers: { router: { apiKey: '$ENV:ROUTER_KEY' } } },
    );
    expect(merged.providers?.router.apiKeyRef).toBeUndefined();
    expect(merged.providers?.router.apiKey).toBe('$ENV:ROUTER_KEY');
  });

  it('does not silently substitute an environment account after a stored connection destination changes', () => {
    const registry = [{ ...definitions[0], defaults: { apiKey: '$ENV:OTHER_ROUTER_ACCOUNT' } }];
    const merged = mergeSettings(
      { currentProvider: 'router', providers: { router: profile } },
      { providers: { router: { baseURL: 'https://different.example/v1' } } },
    );
    const config = resolveActiveProvider(merged, undefined, registry, {
      OTHER_ROUTER_ACCOUNT: 'different-account-secret',
    });
    expect(config?.apiKey).not.toBe('different-account-secret');
  });

  it('does not label a stored credential reference as a missing manual key', () => {
    const snapshot = buildProviderProfilesSnapshot({ router: profile }, 'router', definitions);
    expect(snapshot.profiles[0]?.connectionState).toBeUndefined();
  });
});
