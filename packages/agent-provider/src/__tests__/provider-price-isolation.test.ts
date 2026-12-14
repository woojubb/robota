import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnthropicProvider } from '../anthropic/provider';
import { GeminiProvider } from '../gemini/provider';
import { OpenAIProvider } from '../openai/provider';

import type Anthropic from '@anthropic-ai/sdk';
import type { IModelPrice } from '@robota-sdk/agent-core';

/** Constructing a provider carries no price into shared state: each instance answers only its own. */
const cheap = { inputPerMillion: 1, outputPerMillion: 2 };
const dear = { inputPerMillion: 5, outputPerMillion: 7 };

function stated(model: string, price: IModelPrice) {
  return { [model]: { maxOutput: 1_000, price } };
}

interface IBuilt {
  modelPrice(model: string): IModelPrice | undefined;
}

function expectIsolation(
  model: string,
  tablePrice: IModelPrice,
  build: (models?: ReturnType<typeof stated>) => IBuilt,
): void {
  for (const order of [
    [cheap, dear],
    [dear, cheap],
  ]) {
    const [first, second] = order.map((price) => build(stated(model, price)));
    expect(first?.modelPrice(model)).toEqual(order[0]);
    expect(second?.modelPrice(model)).toEqual(order[1]);
    // A third instance with no stated row answers the vendor table, not either sibling's price.
    expect(build().modelPrice(model)).toMatchObject(tablePrice);
    expect(first?.modelPrice(model)).toEqual(order[0]);
    expect(second?.modelPrice(model)).toEqual(order[1]);
  }
}

describe('provider construction changes no shared price state', () => {
  beforeEach(() => {
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', undefined);
    vi.stubEnv('GOOGLE_VERTEX_BASE_URL', undefined);
    vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
    vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('Anthropic instances answer their own stated price', () => {
    const client = { baseURL: 'https://api.anthropic.com', messages: {} } as unknown as Anthropic;
    expectIsolation(
      'claude-sonnet-4-6',
      { inputPerMillion: 3, outputPerMillion: 15 },
      (models) => new AnthropicProvider({ client, ...(models && { models }) }),
    );
  });

  it('OpenAI instances answer their own stated price', () => {
    const client = new OpenAI({
      apiKey: 'test-key',
      baseURL: 'https://api.openai.com/v1',
      maxRetries: 0,
    });
    expectIsolation(
      'gpt-4o',
      { inputPerMillion: 2.5, outputPerMillion: 10 },
      (models) => new OpenAIProvider({ client, ...(models && { models }) }),
    );
  });

  it('Gemini instances answer their own stated price', () => {
    expectIsolation(
      'gemini-3-flash-preview',
      { inputPerMillion: 0.5, outputPerMillion: 3 },
      (models) => new GeminiProvider({ apiKey: 'test-key', ...(models && { models }) }),
    );
  });
});
