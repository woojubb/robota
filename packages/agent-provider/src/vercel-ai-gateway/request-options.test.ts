import { createUserMessage } from '@robota-sdk/agent-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VercelAIGatewayProvider } from './provider';
import { createVercelAIGatewayProviderDefinition } from './provider-definition';

import type { IChatOptions, IProviderDefinitionConfig } from '@robota-sdk/agent-core';

/** What a provider built from these options asks the service for, in its two ways of asking. */
async function bodies(
  options: IProviderDefinitionConfig['options'],
  call: IChatOptions = {},
): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json({}, { status: 400 });
  });
  const provider = createVercelAIGatewayProviderDefinition().createProvider({
    name: 'vercel-ai-gateway',
    model: 'vendor/model-1',
    apiKey: 'synthetic',
    ...(options && { options }),
  });
  await provider.chat([createUserMessage('hi')], call).catch(() => undefined);
  await provider
    .chat([createUserMessage('hi')], { ...call, onTextDelta: () => undefined })
    .catch(() => undefined);
  return sent;
}

describe('who may serve a call through the gateway', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is left to the service when the configuration names nobody', async () => {
    for (const body of await bodies(undefined)) expect(body).not.toHaveProperty('providerOptions');
  });

  it('is what the configuration names, on every request', async () => {
    const routing = { only: ['anthropic'], zeroDataRetention: true };
    const sent = await bodies({ routing, extraBody: { user: 'u' } });
    expect(sent).toHaveLength(2);
    for (const body of sent)
      expect(body).toMatchObject({ providerOptions: { gateway: routing }, user: 'u' });
  });

  it.each([
    [{ olny: ['anthropic'] }, /olny/],
    [{ only: [] }, /only/],
    [{ only: 'anthropic' }, /only/],
    [{ zeroDataRetention: 'yes' }, /zeroDataRetention/],
    ['anthropic', /routing/],
    [{}, /routing/],
  ])('refuses %j, which would leave calls unrestricted', async (routing, named) => {
    await expect(bodies({ routing } as never)).rejects.toThrow(named);
  });

  it('refuses to be set twice', async () => {
    await expect(
      bodies({ routing: { only: ['a'] }, extraBody: { providerOptions: {} } }),
    ).rejects.toThrow(/providerOptions/);
  });
});

describe('whether a model thinks before it answers through the gateway', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is left to the model when the configuration says nothing', async () => {
    for (const body of await bodies(undefined)) expect(body).not.toHaveProperty('reasoning');
  });

  it('is what the configuration says, on every request and beside the routing', async () => {
    const sent = await bodies({ reasoning: { enabled: false }, routing: { only: ['a'] } });
    expect(sent).toHaveLength(2);
    for (const body of sent)
      expect(body).toMatchObject({
        reasoning: { enabled: false },
        providerOptions: { gateway: { only: ['a'] } },
      });
  });

  it('is what a call asks for when it names an effort of its own', async () => {
    const off = { reasoning: { enabled: false } };
    for (const body of await bodies(off, { effort: 'high' }))
      expect(body).not.toHaveProperty('reasoning');
    for (const body of await bodies(off, { effort: 'auto' }))
      expect(body).toHaveProperty('reasoning', { enabled: false });
  });

  it.each([
    [{ enable: false }, /enable/],
    [{ enabled: 'no' }, /enabled/],
    [{ enabled: false, max_tokens: 100 }, /max_tokens/],
    [{}, /enabled/],
    [false, /reasoning/],
  ])('refuses %j, which would leave the model thinking', async (reasoning, named) => {
    await expect(bodies({ reasoning } as never)).rejects.toThrow(named);
  });

  it('refuses an executor, which could not send it', () => {
    const executor = { executeChat: async () => undefined } as never;
    expect(() => new VercelAIGatewayProvider({ executor, reasoning: { enabled: false } })).toThrow(
      /executor/,
    );
  });
});
