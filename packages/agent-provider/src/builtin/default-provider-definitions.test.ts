import { describe, expect, it } from 'vitest';

import { createDefaultProviderDefinitions } from './default-provider-definitions.js';

/**
 * Keep the original provider order when adding a service, and retain each provider's factory.
 * ByteDance is a media/video provider and remains outside the chat provider set.
 */
describe('createDefaultProviderDefinitions (golden)', () => {
  it('appends OpenRouter, Groq and the Vercel AI Gateway while preserving the original chat provider order', () => {
    const types = createDefaultProviderDefinitions().map((d) => d.type);
    expect(types).toEqual([
      'anthropic',
      'openai',
      'gemini',
      'gemma',
      'qwen',
      'deepseek',
      'openrouter',
      'groq',
      'vercel-ai-gateway',
    ]);
  });

  it('offers Groq as its own service and leaves the model to the profile', () => {
    const groq = createDefaultProviderDefinitions().find(
      (definition) => definition.type === 'groq',
    );
    expect(groq?.defaults?.model).toBeUndefined();
    expect(groq?.defaults?.baseURL).toBe('https://api.groq.com/openai/v1');
    expect(groq?.setupSteps?.find((step) => step.key === 'model')).toMatchObject({
      required: true,
    });
    const provider = groq?.createProvider({
      name: 'groq',
      model: 'openai/gpt-oss-20b',
      apiKey: 'fixture-key',
    });
    expect(provider?.name).toBe('groq');
    expect(provider?.endpointIsVendorDefault?.()).toBe(true);
  });

  it('offers the Vercel AI Gateway as its own service and leaves the model to the profile', () => {
    const gateway = createDefaultProviderDefinitions().find(
      (definition) => definition.type === 'vercel-ai-gateway',
    );
    expect(gateway?.defaults?.model).toBeUndefined();
    expect(gateway?.defaults?.baseURL).toBe('https://ai-gateway.vercel.sh/v1');
    expect(gateway?.defaults?.apiKey).toBe('$ENV:AI_GATEWAY_API_KEY');
    expect(gateway?.setupSteps?.find((step) => step.key === 'model')).toMatchObject({
      required: true,
    });
    expect(() =>
      gateway?.createProvider({ name: 'vercel-ai-gateway', model: 'openai/gpt-oss-20b' }),
    ).toThrow('Provider vercel-ai-gateway requires apiKey');
    expect(() =>
      gateway?.createProvider({
        name: 'vercel-ai-gateway',
        model: 'openai/gpt-oss-20b',
        apiKey: 'fixture-key',
        options: { durableOperations: {} },
      }),
    ).toThrow('does not support durableOperations');
    const provider = gateway?.createProvider({
      name: 'vercel-ai-gateway',
      model: 'openai/gpt-oss-20b',
      apiKey: 'fixture-key',
    });
    expect(provider?.name).toBe('vercel-ai-gateway');
    expect(provider?.endpointIsVendorDefault?.()).toBe(false);
  });

  it('offers OpenRouter as its own service with browser and key setup', () => {
    const definitions = createDefaultProviderDefinitions();
    const router = definitions.find((definition) => definition.type === 'openrouter');
    expect(definitions.filter((d) => d.type.startsWith('openrouter'))).toHaveLength(1);
    expect(router?.connectionMethods).toEqual(['api-key', 'browser']);
    expect(router?.defaults?.baseURL).toBe('https://openrouter.ai/api/v1');
    expect(router?.setupSteps?.some((step) => step.key === 'baseURL')).toBe(false);
    const provider = router?.createProvider({
      name: 'openrouter',
      model: 'anthropic/claude-sonnet-4.6',
      apiKey: 'fixture-key',
    });
    expect(provider?.name).toBe('openrouter');
    expect(provider?.endpointIsVendorDefault?.()).toBe(false);
  });

  it('every definition exposes a createProvider factory', () => {
    for (const definition of createDefaultProviderDefinitions()) {
      expect(typeof definition.createProvider).toBe('function');
    }
  });

  it('declares native web search exactly where a profile can switch it on', () => {
    // A host reads `nativeWebTools` to decide where it may set the profile option; a declaration the
    // provider does not honour, or an honoured option it does not declare, would let them drift.
    // Gemini is the deliberate exception: its option works, but only a host can meet Google's terms.
    for (const definition of createDefaultProviderDefinitions()) {
      const profiles = [
        {
          ...(definition.defaults?.baseURL !== undefined && {
            baseURL: definition.defaults.baseURL,
          }),
        },
        { baseURL: 'http://localhost:1234/v1' },
        { options: { apiSurface: 'chat-completions' } },
      ];
      for (const profile of profiles) {
        const build = () =>
          definition.createProvider({
            name: definition.type,
            model: definition.defaults?.model ?? 'test-model',
            apiKey: 'test-key',
            ...profile,
            options: { ...profile.options, nativeWebTools: { webSearch: true } },
          });
        const label = `${definition.type} ${JSON.stringify(profile)}`;
        if (definition.nativeWebTools?.(profile, {}).includes('webSearch') === true) {
          expect(build().getCapabilities?.().nativeWebTools.webSearch.enabled, label).toBe(true);
        } else {
          let enabled = false;
          try {
            enabled = build().getCapabilities?.().nativeWebTools.webSearch.enabled === true;
          } catch {
            enabled = false;
          }
          expect(enabled, label).toBe(definition.type === 'gemini');
        }
      }
    }
    expect(
      createDefaultProviderDefinitions()
        .filter((d) => d.nativeWebTools?.({}, {}).includes('webSearch') === true)
        .map((d) => d.type),
    ).toEqual(['anthropic', 'openai']);
  });

  it('declares, for every built-in provider, the environment its client reads to pick a destination', () => {
    // A child process builds the provider from the parent's configuration; only a declared variable
    // is compared before the parent's credential is handed over. An undeclared one is a gap.
    for (const definition of createDefaultProviderDefinitions()) {
      expect(definition.destinationEnvironment, definition.type).toBeDefined();
      // The shared vitest base removes them, so a gateway in the launching shell reaches no test.
      for (const name of definition.destinationEnvironment ?? [])
        expect(process.env[name], name).toBeUndefined();
    }
    const byType = Object.fromEntries(
      createDefaultProviderDefinitions().map((d) => [d.type, d.destinationEnvironment]),
    );
    expect(byType.anthropic).toContain('ANTHROPIC_BASE_URL');
    expect(byType.openai).toContain('OPENAI_BASE_URL');
    expect(byType.gemini).toContain('GOOGLE_GENAI_USE_VERTEXAI');
  });
});
