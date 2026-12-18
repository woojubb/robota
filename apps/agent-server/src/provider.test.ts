import { readFileSync } from 'node:fs';

import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readConfig } from './config.js';
import { bindings } from './executor.js';
import { providerFactory } from './provider.js';

const env = {
  ROBOTA_SERVER_OPERATOR_TOKENS: 'operator-token-0123456789',
  ROBOTA_SERVER_MODELS: 'vendor/model-1',
  ROBOTA_SERVER_PROVIDER: 'vercel-ai-gateway',
  ROBOTA_SERVER_PROVIDER_API_KEY: 'fixture-key',
};

/** The executor's settings as the production Worker hands them over, with a stand-in key. */
function hosted() {
  const file = new URL('../wrangler.jsonc', import.meta.url);
  const { vars } = ts.parseConfigFileTextToJson(file.pathname, readFileSync(file, 'utf8')).config;
  return readConfig({
    ...env,
    ROBOTA_SERVER_MODELS: vars.MODELS,
    ROBOTA_SERVER_PROVIDER: vars.PROVIDER,
    ROBOTA_SERVER_PROVIDER_BASE_URL: vars.PROVIDER_BASE_URL,
    ROBOTA_SERVER_PROVIDER_OPTIONS: JSON.stringify(vars.PROVIDER_OPTIONS),
  });
}

/** The gateway's answer to one call, streamed when asked to, stating what it debited. */
function answer(init?: RequestInit): Response {
  const asked = JSON.parse(String(init?.body)) as { model: string; stream?: boolean };
  const base = { id: 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV', created: 1, model: asked.model };
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 3,
    total_tokens: 15,
    cost: 0.0000371,
    is_byok: false,
  };
  if (!asked.stream) {
    const message = { role: 'assistant', content: 'ok' };
    const choices = [{ index: 0, finish_reason: 'stop', message }];
    return Response.json({ ...base, object: 'chat.completion', choices, usage });
  }
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage },
  ].map((part) => JSON.stringify({ ...base, object: 'chat.completion.chunk', ...part }));
  return new Response([...chunks, '[DONE]'].map((data) => `data: ${data}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('the model provider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['agent.turn@1', 'agent.run@1'])(
    'records what the hosted server was charged for %s beside its tokens',
    async (capability) => {
      // A charge counts only from the address that was called, which a made-up response does not carry.
      const fetched = vi.fn(async (url: unknown, init?: RequestInit) =>
        Object.defineProperty(answer(init), 'url', { value: String(url) }),
      );
      vi.stubGlobal('fetch', fetched);
      const config = hosted();
      const { executor } = bindings(config).find((one) => one.executor.capability === capability)!;
      const request = {
        input: 'hi',
        model: config.defaultModel,
        tools: [],
        mcpServers: [],
        connections: [],
        maxModelCalls: 2,
      };
      const outcome = await executor.execute(request as never, new AbortController().signal, {
        report: async () => true,
      } as never);

      expect(fetched).toHaveBeenCalledOnce();
      expect(outcome).toMatchObject({ result: { output: 'ok' } });
      expect(outcome.usage).toEqual({
        units: 15,
        detail: { promptTokens: 12, completionTokens: 3, chargeMicroUsd: 38 },
        status: 'reported',
      });
    },
  );

  it('states the limits of every model the hosted server offers', () => {
    const config = hosted();
    const create = providerFactory(config);
    expect(config.models).not.toEqual([]);
    for (const model of config.models)
      expect(create?.(model).modelLimits?.(model)).toEqual({
        contextWindow: expect.any(Number),
        maxOutput: expect.any(Number),
      });
  });

  it('stops the server at start for a provider or an option it does not know', () => {
    expect(() => bindings(readConfig({ ...env, ROBOTA_SERVER_PROVIDER: 'nonsense' }))).toThrow(
      /Unknown provider: nonsense/,
    );
    const options = JSON.stringify({ models: { 'vendor/model-1': { window: 1 } } });
    expect(() => bindings(readConfig({ ...env, ROBOTA_SERVER_PROVIDER_OPTIONS: options }))).toThrow(
      /window/,
    );
  });

  it('builds no provider without a key', () => {
    const config = readConfig({ ...env, ROBOTA_SERVER_PROVIDER_API_KEY: '' });
    expect(providerFactory(config)).toBeUndefined();
  });
});
