import Anthropic from '@anthropic-ai/sdk';
import { createProviderFromConfig } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAnthropicProviderDefinition } from '../anthropic/provider-definition.js';
import { AnthropicProvider } from '../anthropic/provider.js';
import { createDeepSeekProviderDefinition } from '../deepseek/provider-definition.js';
import { DeepSeekProvider } from '../deepseek/provider.js';
import { createGemmaProviderDefinition } from '../gemma/provider-definition.js';
import { GemmaProvider } from '../gemma/provider.js';
import { createGroqProviderDefinition } from '../groq/provider-definition.js';
import { GroqProvider } from '../groq/provider.js';
import { createManagedOpenAIProvider } from '../openai/managed-provider.js';
import { createOpenAIProviderDefinition } from '../openai/provider-definition.js';
import { OpenAIProvider } from '../openai/provider.js';
import { createOpenRouterProviderDefinition } from '../openrouter/provider-definition.js';
import { OpenRouterProvider } from '../openrouter/provider.js';
import { createQwenProviderDefinition } from '../qwen/provider-definition.js';
import { QwenProvider } from '../qwen/provider.js';
import { createVercelAIGatewayProviderDefinition } from '../vercel-ai-gateway/provider-definition.js';
import { VercelAIGatewayProvider } from '../vercel-ai-gateway/provider.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

const client = vi.hoisted(() =>
  vi.fn(function () {
    return {};
  }),
);
vi.mock('openai', () => ({ default: client }));
vi.mock('@anthropic-ai/sdk', () => ({ default: client }));

const LONGEST = 2_147_483_647;

/** The `timeout` each client was made with; a client that was given none answers `'none'`. */
function timeoutsGivenToClients(): unknown[] {
  const inits = client.mock.calls as unknown as [{ timeout?: number }][];
  return inits.map(([init]) => ('timeout' in init ? init.timeout : 'none'));
}

beforeEach(() => {
  client.mockClear();
});

describe.each([
  ['anthropic', createAnthropicProviderDefinition, 1],
  ['deepseek', createDeepSeekProviderDefinition, 1],
  ['gemma', createGemmaProviderDefinition, 1],
  ['groq', createGroqProviderDefinition, 1],
  ['openai', createOpenAIProviderDefinition, 1],
  ['openrouter', createOpenRouterProviderDefinition, 1],
  // Its second client is the one of the Responses surface.
  ['qwen', createQwenProviderDefinition, 2],
  ['vercel-ai-gateway', createVercelAIGatewayProviderDefinition, 1],
] as const)('%s built from settings', (name, define: () => IProviderDefinition, clients) => {
  it.each([
    [0, 'none'],
    [-1, 'none'],
    [NaN, 'none'],
    [Infinity, 'none'],
    [1.5, 2],
    [750, 750],
    [LONGEST + 1, LONGEST],
  ])('gives its client, for a timeout of %d, %s', (timeout, given) => {
    createProviderFromConfig(
      { name, model: 'model-a', apiKey: 'fixture-key', baseURL: 'https://model.test/v1', timeout },
      [define()],
    );
    expect(timeoutsGivenToClients()).toEqual(Array(clients).fill(given));
  });
});

const apiKey = 'fixture-key';

describe.each<[string, (timeout: number) => unknown]>([
  ['AnthropicProvider', (timeout) => new AnthropicProvider({ apiKey, timeout })],
  [
    'AnthropicProvider with a client',
    (timeout) => new AnthropicProvider({ client: new Anthropic({ apiKey }), timeout }),
  ],
  ['DeepSeekProvider', (timeout) => new DeepSeekProvider({ apiKey, timeout })],
  ['GemmaProvider', (timeout) => new GemmaProvider({ apiKey, timeout })],
  [
    'GemmaProvider with a client',
    (timeout) => new GemmaProvider({ client: new OpenAI({ apiKey }), timeout }),
  ],
  ['GroqProvider', (timeout) => new GroqProvider({ apiKey, timeout })],
  ['OpenAIProvider', (timeout) => new OpenAIProvider({ apiKey, timeout })],
  [
    'OpenAIProvider with a client',
    (timeout) => new OpenAIProvider({ client: new OpenAI({ apiKey }), timeout }),
  ],
  ['OpenRouterProvider', (timeout) => new OpenRouterProvider({ apiKey, timeout })],
  ['QwenProvider', (timeout) => new QwenProvider({ apiKey, timeout })],
  ['VercelAIGatewayProvider', (timeout) => new VercelAIGatewayProvider({ apiKey, timeout })],
  [
    'createManagedOpenAIProvider',
    (timeout) =>
      createManagedOpenAIProvider({
        stateDir: 'never-opened',
        apiKey,
        baseURL: 'https://relay.test/v1',
        model: 'model-a',
        timeout,
      }),
  ],
])('%s', (_name, make) => {
  it.each([0, -1, 1.5, NaN, Infinity, LONGEST + 1])(
    'refuses a timeout of %d by name',
    (timeout) => {
      expect(() => make(timeout)).toThrow(
        /^Configuration Error: timeout must be a whole number of milliseconds from 1 to 2147483647/,
      );
    },
  );
});
