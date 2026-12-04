import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import type { IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';
import { createManagedOpenAIProvider } from '../managed-provider';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});
const messages: TUniversalMessage[] = [
  { role: 'user', state: 'complete', id: 'u', timestamp: new Date(), content: 'private prompt' },
];
const options: IChatOptions = {
  executionId: 'run-a',
  tools: [
    {
      name: 'lookup',
      description: 'Read a record',
      parameters: { type: 'object', properties: {} },
    },
  ],
};
const call = { id: 'call_a', type: 'function', function: { name: 'lookup', arguments: '{}' } };
const text = () =>
  Response.json({
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  });
const chunk = (delta: unknown, reason: string | null = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n';
const sse = (value: string) =>
  new Response(value, { headers: { 'Content-Type': 'text/event-stream' } });
function fixture(serve: typeof fetch, config: { baseURL?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'managed-provider-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const provider = createManagedOpenAIProvider({
    stateDir: join(dir, 'model-operations'),
    apiKey: 'private-provider-key',
    model: 'approved',
    baseURL: 'https://relay.invalid/v1',
    ...config,
    fetch: serve,
  });
  cleanups.push(() => provider.closeJournal());
  return { provider, dir };
}

describe('managed relay model operations', () => {
  it('sends the same ID and exact body on an acknowledged relay retry and a new ID on an independent request', async () => {
    const sent: { id: string | undefined; body: string }[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const bytes of req) chunks.push(bytes);
      const id = req.headers['idempotency-key'] as string;
      sent.push({ id, body: Buffer.concat(chunks).toString() });
      if (sent.length === 1) {
        res
          .writeHead(503, { 'Idempotency-Key': id, 'X-Robota-Operation-Status': 'not-dispatched' })
          .end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(await text().text());
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Fixture did not start');
      const { provider } = fixture(fetch, { baseURL: 'http://127.0.0.1:' + address.port + '/v1' });
      expect((await provider.chat(messages)).content).toBe('ok');
      expect((await provider.chat(messages)).content).toBe('ok');
      expect(sent).toHaveLength(3);
      expect(sent[0]).toEqual(sent[1]);
      expect(sent[0]?.id).toMatch(/^[a-f0-9-]{36}$/);
      expect(sent[2]?.id).not.toBe(sent[1]?.id);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it.each(['lost', 'ordinary-503', 'wrong-proof', 'exhausted', 'redirect'] as const)(
    'keeps %s fenced across new executions and provider restart',
    async (scenario) => {
      let requests = 0;
      const serve: typeof fetch = async (_url, init) => {
        requests++;
        if (scenario === 'lost') throw new Error('private-provider-key');
        const id = new Headers(init?.headers).get('Idempotency-Key')!;
        const headers = new Headers();
        if (scenario === 'exhausted' || scenario === 'wrong-proof') {
          headers.set('Idempotency-Key', scenario === 'exhausted' ? id : 'wrong');
          headers.set('X-Robota-Operation-Status', 'not-dispatched');
        }
        return new Response('private response', {
          status: scenario === 'redirect' ? 302 : 503,
          headers,
        });
      };
      const { provider, dir } = fixture(serve);
      await expect(provider.chat(messages, options)).rejects.toThrow(
        'Managed model operation could not be verified',
      );
      await expect(provider.chat(messages, { executionId: 'new' })).rejects.toThrow();
      provider.closeJournal();
      const fresh = createManagedOpenAIProvider({
        stateDir: join(dir, 'model-operations'),
        apiKey: 'replacement-provider-key',
        model: 'approved',
        baseURL: 'https://relay.invalid/v1',
        fetch: serve,
      });
      cleanups.push(() => fresh.closeJournal());
      await expect(fresh.chat(messages, { executionId: 'replacement' })).rejects.toThrow();
      expect(requests).toBe(scenario === 'exhausted' ? 2 : 1);
    },
  );

  it('persists a tool boundary and accepts its exact completed live continuation once', async () => {
    const sent: string[] = [];
    const { provider } = fixture(async (_url, init) => {
      sent.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return sent.length === 1
        ? sse(
            chunk({ tool_calls: [{ ...call, index: 0 }] }) +
              chunk({}, 'tool_calls') +
              'data: [DONE]\n\n',
          )
        : text();
    });
    const result = await provider.chat(messages, { ...options, onTextDelta: () => undefined });
    expect(result.role === 'assistant' && result.toolCalls).toEqual([call]);
    const tool: TUniversalMessage = {
      id: 't',
      timestamp: new Date(),
      state: 'complete',
      role: 'tool',
      content: 'found',
      toolCallId: call.id,
      metadata: { success: true },
    };
    const next = [...messages, result, tool];
    await expect(provider.chat(next, { ...options, executionId: 'other' })).rejects.toThrow();
    await expect(
      provider.chat([...messages, result, { ...tool, metadata: { success: false } }], options),
    ).rejects.toThrow();
    await expect(
      provider.chat([...messages, result, { ...tool, toolCallId: 'different' }], options),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
    expect((await provider.chat(next, options)).content).toBe('ok');
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toBe(sent[0]);
    await expect(provider.chat(next, options)).rejects.toThrow();
    expect(sent).toHaveLength(2);
  });

  it('releases a complete streamed tool only once and keeps its pending scope fenced on restart', async () => {
    let count = 0;
    const serve: typeof fetch = async () => {
      count++;
      return sse(
        chunk({ content: 'reading' }) +
          chunk({
            tool_calls: [{ ...call, index: 0, function: { ...call.function, arguments: '{' } }],
          }) +
          chunk({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }) +
          chunk({}, 'tool_calls') +
          'data: [DONE]\n\n',
      );
    };
    const { provider, dir } = fixture(serve);
    const replies: TUniversalMessage[] = [];
    for await (const reply of provider.chatStream(messages, options)) replies.push(reply);
    expect(replies[0]).toMatchObject({ content: 'reading', metadata: { isComplete: false } });
    expect(
      replies.filter((reply) => reply.role === 'assistant' && reply.toolCalls?.length),
    ).toHaveLength(1);
    const last = replies.at(-1)!;
    expect(last).toMatchObject({
      toolCalls: [call],
      metadata: { finishReason: 'tool_calls', isComplete: true },
    });
    provider.closeJournal();
    const fresh = createManagedOpenAIProvider({
      stateDir: join(dir, 'model-operations'),
      apiKey: 'private-provider-key',
      model: 'approved',
      baseURL: 'https://relay.invalid/v1',
      fetch: serve,
    });
    cleanups.push(() => fresh.closeJournal());
    const result: TUniversalMessage = {
      id: 'r',
      role: 'tool',
      name: 'lookup',
      state: 'complete',
      timestamp: new Date(),
      toolCallId: call.id,
      content: 'found',
      metadata: { success: true },
    };
    await expect(fresh.chat([...messages, last, result], options)).rejects.toThrow();
    await expect(fresh.chat(messages, { executionId: 'new' })).rejects.toThrow();
    expect(count).toBe(1);
  });

  it.each(['length', 'content_filter'])(
    'accepts terminal text with %s and admits the next run',
    async (reason) => {
      const { provider } = fixture(async () =>
        sse(chunk({ content: 'partial text' }) + chunk({}, reason) + 'data: [DONE]\n\n'),
      );
      for (const executionId of ['first', 'second']) {
        const replies: TUniversalMessage[] = [];
        for await (const reply of provider.chatStream(messages, { executionId }))
          replies.push(reply);
        expect(replies[0].content).toBe('partial text');
        expect(replies.at(-1)?.metadata).toMatchObject({ isComplete: true, finishReason: reason });
      }
    },
  );

  it.each([
    'no-finish',
    'no-done',
    'bad-arguments',
    'no-id',
    'unoffered',
    'truncated-tool',
  ] as const)('withholds tools on a %s SSE response and refuses retry', async (scenario) => {
    const piece = {
      ...call,
      id: scenario === 'no-id' ? '' : call.id,
      index: 0,
      function: {
        name: scenario === 'unoffered' ? 'absent' : call.function.name,
        arguments: scenario === 'bad-arguments' ? '{' : '{}',
      },
    };
    const wire =
      chunk({ tool_calls: [piece] }) +
      (scenario === 'no-finish'
        ? ''
        : chunk({}, scenario === 'truncated-tool' ? 'length' : 'tool_calls')) +
      (scenario === 'no-done' ? '' : 'data: [DONE]\n\n');
    let count = 0;
    const { provider } = fixture(async () => {
      count++;
      return sse(wire);
    });
    const received: TUniversalMessage[] = [];
    await expect(
      (async () => {
        for await (const message of provider.chatStream(messages, options)) received.push(message);
      })(),
    ).rejects.toThrow();
    expect(
      received.some((message) => message.role === 'assistant' && message.toolCalls?.length),
    ).toBe(false);
    await expect(provider.chat(messages)).rejects.toThrow();
    expect(count).toBe(1);
  });
});
