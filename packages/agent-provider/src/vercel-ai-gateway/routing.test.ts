import { createUserMessage } from '@robota-sdk/agent-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createVercelAIGatewayProviderDefinition } from './provider-definition';

import type { IProviderDefinitionConfig } from '@robota-sdk/agent-core';

/** What a provider built from these options asks the service for, in its two ways of asking. */
async function bodies(
  options: IProviderDefinitionConfig['options'],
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
  await provider.chat([createUserMessage('hi')], {}).catch(() => undefined);
  await provider
    .chat([createUserMessage('hi')], { onTextDelta: () => undefined })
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
