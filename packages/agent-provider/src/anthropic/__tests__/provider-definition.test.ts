import { describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '../provider.js';
import { createAnthropicProviderDefinition } from '../provider-definition.js';

vi.mock('../provider.js', () => {
  const MockAnthropicProvider = vi.fn().mockImplementation(function (options: object) {
    return {
      name: 'anthropic',
      options,
    };
  });
  return { AnthropicProvider: MockAnthropicProvider };
});

describe('createAnthropicProviderDefinition', () => {
  it('requires an API key credential', () => {
    const definition = createAnthropicProviderDefinition();

    expect(definition.credentialRequirement).toEqual({
      anyOf: ['apiKey'],
      incompatible: {
        environmentNames: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN'],
        prefixes: ['sk-ant-oat'],
        message: expect.stringMatching(/Console API key.*Claude Code.*setup-token/),
      },
    });
    expect(definition.requiresApiKey).toBe(true);
    expect(definition.setupHelpLinks).toEqual([
      {
        kind: 'api-key',
        label: 'Anthropic API keys',
        url: 'https://platform.claude.com/settings/keys',
        sourceUrl: 'https://platform.claude.com/docs/en/api/overview',
        lastVerifiedAt: '2026-05-08',
      },
    ]);
  });

  it('creates a provider from an API key', () => {
    const definition = createAnthropicProviderDefinition();

    definition.createProvider({
      name: 'anthropic',
      model: 'claude-sonnet-4-6',
      apiKey: 'sk-ant-test',
    });

    expect(AnthropicProvider).toHaveBeenCalledWith({
      apiKey: 'sk-ant-test',
      defaultModel: 'claude-sonnet-4-6',
    });
  });

  it('rejects an OAuth reference even when its resolved value is opaque', () => {
    const definition = createAnthropicProviderDefinition();

    expect(() =>
      definition.createProvider({
        name: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKeyEnv: 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
        apiKey: 'opaque-fixture',
      }),
    ).toThrow(/Console API key.*Claude Code/);
  });

  it('lists active, deprecated and retired models with their lifecycle, never a snapshot', () => {
    const definition = createAnthropicProviderDefinition();
    const entries = definition.modelCatalog;

    expect(definition.defaults?.model).toBe('claude-sonnet-4-6');
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'claude-sonnet-4-6', lifecycle: 'active' }),
        expect.objectContaining({ id: 'claude-opus-4-5', lifecycle: 'deprecated' }),
        expect.objectContaining({ id: 'claude-sonnet-4-5', lifecycle: 'unavailable' }),
      ]),
    );
    expect(entries?.map((entry) => entry.id)).not.toContain('claude-sonnet-4-5-20250929');
  });

  it('rejects missing credentials', () => {
    const definition = createAnthropicProviderDefinition();

    expect(() =>
      definition.createProvider({
        name: 'anthropic',
        model: 'claude-sonnet-4-6',
      }),
    ).toThrow('Provider anthropic requires apiKey');
  });
});
