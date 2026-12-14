import { describe, expect, it } from 'vitest';

import { createGroqProviderDefinition } from '../groq/provider-definition.js';
import { createOpenRouterProviderDefinition } from '../openrouter/provider-definition.js';
import { createVercelAIGatewayProviderDefinition } from '../vercel-ai-gateway/provider-definition.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

// A gateway model is listed in no provider table: the profile's stated facts are its only window.
describe.each([
  ['vercel-ai-gateway', createVercelAIGatewayProviderDefinition],
  ['openrouter', createOpenRouterProviderDefinition],
  ['groq', createGroqProviderDefinition],
] as const)('%s', (name, create: () => IProviderDefinition) => {
  it('answers the window and output limit a profile states for its model', () => {
    const provider = create().createProvider({
      name,
      model: 'vendor/model-a',
      apiKey: 'fixture-key',
      options: { models: { 'vendor/model-a': { contextWindow: 262_144, maxOutput: 8_192 } } },
    });
    expect(provider.modelLimits?.('vendor/model-a')).toEqual({
      contextWindow: 262_144,
      maxOutput: 8_192,
    });
  });

  it('refuses a stated fact of the wrong type by name', () => {
    expect(() =>
      create().createProvider({
        name,
        model: 'vendor/model-a',
        apiKey: 'fixture-key',
        options: { models: { 'vendor/model-a': { contextWindow: 'large' } } },
      }),
    ).toThrow('contextWindow');
  });
});
