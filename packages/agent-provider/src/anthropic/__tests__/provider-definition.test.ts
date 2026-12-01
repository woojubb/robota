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

    expect(definition.credentialRequirement).toBeUndefined();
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

  it('offers active and deprecated models and omits retired models from the catalog', () => {
    const definition = createAnthropicProviderDefinition();
    const entries = definition.modelCatalog?.entries;

    expect(definition.defaults?.model).toBe('claude-sonnet-4-6');
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'claude-sonnet-4-6', lifecycle: 'active' }),
        expect.objectContaining({ id: 'claude-opus-4-5', lifecycle: 'deprecated' }),
      ]),
    );
    expect(entries?.map((entry) => entry.id)).not.toContain('claude-sonnet-4-5');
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
