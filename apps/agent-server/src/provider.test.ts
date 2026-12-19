import { readFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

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
        spending: async () => undefined,
      } as never);

      expect(fetched).toHaveBeenCalledOnce();
      // The one company the privacy policy names answers, and is asked to keep nothing.
      expect(JSON.parse(String(fetched.mock.calls[0]?.[1]?.body))).toMatchObject({
        model: expect.stringMatching(/^anthropic\//),
        providerOptions: { gateway: { only: ['anthropic'], zeroDataRetention: true } },
        // The length a caller allows is for the answer, so the model does not think within it.
        reasoning: { enabled: false },
      });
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

describe('a model that says nothing', () => {
  const SILENCE_MS = 150;
  const ANSWER_MS = 1_500;
  let server: Server;
  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  const chunk = (delta: object, finish_reason: string | null = null): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'vendor/model-1', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;

  /** Runs a capability on a service that answers as `respond` does, on each call in turn. */
  async function run(
    capability: string,
    respond: (response: ServerResponse, call: number) => Promise<void> | void,
  ) {
    let calls = 0;
    server = createServer((request, response) => {
      request.resume().on('end', () => void respond(response, (calls += 1)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const config = readConfig({
      ...env,
      ROBOTA_SERVER_PROVIDER_BASE_URL: `http://127.0.0.1:${port}/v1`,
    });
    const { executor } = bindings(config, { silenceMs: SILENCE_MS, answerMs: ANSWER_MS }).find(
      (one) => one.executor.capability === capability,
    )!;
    const request = {
      input: 'hi',
      model: config.defaultModel,
      tools: [],
      mcpServers: [],
      connections: [],
      maxModelCalls: 2,
    };
    const outcome = await executor
      .execute(request as never, new AbortController().signal, {
        report: async () => true,
        spending: async () => undefined,
      } as never)
      .catch((error: unknown) => error);
    return { outcome, calls: () => calls };
  }
  const stream = { 'content-type': 'text/event-stream' };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it.each([
    ['agent.run@1', 'agent.run/model-network', 'no answer', () => undefined],
    ['agent.turn@1', 'agent.turn/model-network', 'no answer', () => undefined],
    [
      'agent.run@1',
      'agent.run/model-network',
      'only a sign that it is open',
      (response: ServerResponse) => void response.writeHead(200, stream).write(': waiting\n\n'),
    ],
  ])(
    'is asked once more and then ends %s with %s, after %s',
    async (capability, reason, _what, respond) => {
      const started = Date.now();
      const { outcome, calls } = await run(capability, respond);
      expect(outcome).toMatchObject({ code: 'failed', reason });
      expect(calls()).toBe(2);
      expect(Date.now() - started).toBeLessThan(SILENCE_MS * 10);
    },
  );

  it('is not waited for longer because the service asks to be called again later', async () => {
    const started = Date.now();
    const { outcome } = await run('agent.run@1', (response) => {
      response.writeHead(503, { 'retry-after': '5' }).end();
    });
    expect(outcome).toMatchObject({ code: 'failed', reason: 'agent.run/model-network' });
    expect(Date.now() - started).toBeLessThan(SILENCE_MS * 10);
  });

  it('is forgiven once when it answers the second time', async () => {
    const { outcome, calls } = await run('agent.run@1', (response, call) => {
      if (call === 1) return;
      response.writeHead(200, stream).end(`${chunk({ content: 'ok' }, 'stop')}data: [DONE]\n\n`);
    });
    expect(outcome).toMatchObject({ result: { output: 'ok' } });
    expect(calls()).toBe(2);
  });

  it('is not one whose long answer is still coming in, in words or in a tool call', async () => {
    const { outcome, calls } = await run('agent.run@1', async (response) => {
      response.writeHead(200, stream);
      for (let part = 0; part < 6; part += 1) {
        response.write(chunk({ content: `${part}` }));
        await pause(SILENCE_MS / 2);
        response.write(chunk({ role: 'assistant' }));
        await pause(SILENCE_MS / 2);
      }
      response.end(`${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
    expect(outcome).toMatchObject({ result: { output: '012345' } });
    expect(calls()).toBe(1);
  });

  it('does not hold a run by sending a little at a time without end', async () => {
    const started = Date.now();
    const { outcome, calls } = await run('agent.run@1', async (response) => {
      response.writeHead(200, stream);
      while (!response.destroyed) {
        response.write(chunk({ content: '.' }));
        await pause(SILENCE_MS / 2);
      }
    });
    expect(outcome).toMatchObject({ code: 'failed', reason: 'agent.run/model-network' });
    expect(calls()).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(ANSWER_MS - 50);
    expect(Date.now() - started).toBeLessThan(ANSWER_MS * 2);
  });

  it('is not asked again when it stops in the middle of its answer', async () => {
    const { outcome, calls } = await run('agent.run@1', (response) => {
      response.writeHead(200, stream).write(chunk({ content: 'half of' }));
    });
    expect(outcome).toMatchObject({ code: 'failed', reason: 'agent.run/model-network' });
    expect(calls()).toBe(1);
  });
});
