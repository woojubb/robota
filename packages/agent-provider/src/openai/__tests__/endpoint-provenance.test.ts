/**
 * The advertised gateway configuration must not report enforcement it has not
 * got.
 *
 * `llms.txt` and `types.ts` advertise `baseURL` for OpenAI-compatible gateways. Setting it also
 * switches the API surface to `chat-completions` (`resolveApiSurface`), so it is precisely the
 * configuration where whatever is on the far end is least likely to honour a structured-output
 * parameter — and the runtime claimed early enforcement on it anyway.
 *
 * This provider declares no capability table by choice; nobody has verified one, and inventing one
 * would be a fabricated claim. It can still answer this question, which is why the endpoint signal is
 * a separate member rather than a field on the table.
 */

import OpenAI from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OPENAI_MODEL_EFFORT_TABLE } from '../model-effort-table';
import { OpenAIProvider } from '../provider';

import type { IAIProvider } from '@robota-sdk/agent-core';

describe('OpenAI endpoint provenance', () => {
  it('reports the vendor endpoint when no baseURL is configured', () => {
    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    expect(provider.endpointIsVendorDefault()).toBe(true);
  });

  it('reports a gateway when baseURL is configured', () => {
    const provider = new OpenAIProvider({ apiKey: 'test-key', baseURL: 'https://gateway.test/v1' });
    expect(provider.endpointIsVendorDefault()).toBe(false);
  });

  it('still declares no capability table, so the signal cannot depend on one', () => {
    // If the endpoint signal had been a field on the table, this provider could only report its
    // endpoint by first inventing capability claims nobody verified. Read through `IAIProvider`
    // rather than the class: `capabilityTable` is optional on the contract, and the point is that
    // this provider leaves it unimplemented while still answering the endpoint question.
    const provider: IAIProvider = new OpenAIProvider({
      apiKey: 'test-key',
      baseURL: 'https://gateway.test/v1',
    });
    expect(provider.capabilityTable).toBeUndefined();
    expect(provider.endpointIsVendorDefault?.()).toBe(false);
  });
});

describe('OpenAI native effort endpoint', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('offers the verified table on the SDK default endpoint for Responses only', () => {
    vi.stubEnv('OPENAI_BASE_URL', undefined);
    expect(new OpenAIProvider({ apiKey: 'test-key' }).effortTable()).toBe(
      OPENAI_MODEL_EFFORT_TABLE,
    );
    const chatCompletions = new OpenAIProvider({
      apiKey: 'test-key',
      apiSurface: 'chat-completions',
    });
    expect(chatCompletions.effortTable()).toBeUndefined();
  });

  it('omits effort when the SDK reads a gateway from the environment', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://gateway.test/v1');
    expect(new OpenAIProvider({ apiKey: 'test-key' }).effortTable()).toBeUndefined();
  });

  it('omits effort for an injected gateway client even on Responses', () => {
    const client = new OpenAI({ apiKey: 'test-key', baseURL: 'https://gateway.test/v1' });
    expect(new OpenAIProvider({ client, apiSurface: 'responses' }).effortTable()).toBeUndefined();
  });
});
