import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import OpenAI from 'openai';
import { afterEach, describe, expect, it } from 'vitest';
import type { IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';
import { ManagedOperationStore } from '../managed-operation-store';
import { createManagedOpenAIProvider } from '../managed-provider';
import { OpenAIProvider } from '../provider';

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
function fixture(
  serve: typeof fetch,
  config: { baseURL?: string; parallelToolCalls?: boolean } = {},
) {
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

const bothTools = [...options.tools!, { ...options.tools![0], name: 'second' }];
function modelReply(names: string[], stream: boolean): Response {
  const calls = names.map((name, index) => ({
    ...call,
    id: 'call_' + index,
    function: { name, arguments: '{}' },
  }));
  const reason = calls.length ? 'tool_calls' : 'stop';
  if (stream) {
    const delta = calls.length
      ? { tool_calls: calls.map((tool, index) => ({ ...tool, index })) }
      : { content: 'ok' };
    return sse(chunk(delta) + chunk({}, reason) + 'data: [DONE]\n\n');
  }
  return Response.json({
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: calls.length ? null : 'ok', tool_calls: calls },
        finish_reason: reason,
      },
    ],
  });
}

describe('OpenAI transport platform contract', () => {
  it('sends an ordinary Chat Completions POST without an operation key', async () => {
    const sent: { method?: string; url?: string; keyed: boolean }[] = [];
    const server = createServer(async (req, res) => {
      sent.push({ method: req.method, url: req.url, keyed: 'idempotency-key' in req.headers });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(await text().text());
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Fixture did not start');
      const baseURL = 'http://127.0.0.1:' + address.port + '/v1';
      const provider = new OpenAIProvider({
        client: new OpenAI({ baseURL, apiKey: 'fixture', maxRetries: 0 }),
        baseURL,
        defaultModel: 'approved',
        apiSurface: 'chat-completions',
      });
      await expect(provider.chat(messages)).resolves.toMatchObject({ content: 'ok' });
      expect(sent).toEqual([{ method: 'POST', url: '/v1/chat/completions', keyed: false }]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it.runIf(process.platform === 'win32')(
    'rejects a strict managed call before reaching the transport',
    async () => {
      let sent = 0;
      const { provider } = fixture(async () => {
        sent++;
        return text();
      });
      await expect(provider.chat(messages)).rejects.toThrow(
        'Managed model operation could not be verified',
      );
      expect(sent).toBe(0);
    },
  );
});

const describePosix = describe.skipIf(process.platform === 'win32');
describePosix.each(['chat', 'chatStream'] as const)('wire tool choice via %s', (method) => {
  const cases: [string, IChatOptions['toolChoice'], string[], boolean, boolean?][] = [
    ['forced requested name', { tool: 'lookup' }, ['lookup'], true],
    ['forced different offered name', { tool: 'lookup' }, ['second'], false],
    ['forced without a call', { tool: 'lookup' }, [], false],
    ['forced twice', { tool: 'lookup' }, ['lookup', 'lookup'], false],
    ['none with text', 'none', [], true],
    ['none with a tool', 'none', ['lookup'], false],
    ['required with both tools', 'required', ['lookup', 'second'], true],
    ['required with text alone', 'required', [], false],
    ['auto with text', 'auto', [], true],
    ['auto with a tool', 'auto', ['second'], true],
    ['auto with an unknown tool', 'auto', ['missing'], false],
    ['single permitted', 'required', ['second'], true, false],
    ['multiple with parallel off', 'required', ['lookup', 'second'], false, false],
    ['multiple with parallel on', 'auto', ['lookup', 'second'], true, true],
  ];
  it.each(cases)('%s', async (_label, choice, names, allowed, parallelToolCalls) => {
    const sent: {
      tool_choice: unknown;
      tools: { function: { name: string } }[];
      parallel_tool_calls?: boolean;
    }[] = [];
    const { provider, dir } = fixture(
      async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return modelReply(names, method === 'chatStream');
      },
      { parallelToolCalls },
    );
    const settings = { ...options, tools: bothTools, toolChoice: choice };
    const replies: TUniversalMessage[] = [];
    const receive = async (): Promise<void> => {
      if (method === 'chat') replies.push(await provider.chat(messages, settings));
      else for await (const reply of provider.chatStream(messages, settings)) replies.push(reply);
    };
    if (allowed) {
      await receive();
      const last = replies.at(-1);
      expect(last?.role).toBe('assistant');
      expect(
        last?.role === 'assistant' && (last.toolCalls ?? []).map((tool) => tool.function.name),
      ).toEqual(names);
    } else {
      await expect(receive()).rejects.toThrow('Managed model operation could not be verified');
      expect(
        replies.some(
          (reply) =>
            reply.role === 'assistant' && (reply.toolCalls?.length || reply.metadata?.isComplete),
        ),
      ).toBe(false);
      await expect(provider.chat(messages, { executionId: 'new' })).rejects.toThrow();
      provider.closeJournal();
      const db = new ManagedOperationStore(join(dir, 'model-operations'));
      try {
        expect(db.listUnresolved().map((row) => row.status)).toEqual(['uncertain']);
      } finally {
        db.close();
      }
    }
    expect(sent).toHaveLength(1);
    const [wire] = sent;
    expect(wire.tool_choice).toEqual(
      typeof choice === 'object' ? { type: 'function', function: { name: choice.tool } } : choice,
    );
    expect(wire.tools.map((tool) => tool.function.name)).toEqual(['lookup', 'second']);
    expect(wire.parallel_tool_calls).toBe(parallelToolCalls);
  });
});

describePosix('managed relay model operations', () => {
  it('rejects unsatisfiable choices before dispatch and allows a corrected request', async () => {
    let sent = 0;
    const { provider } = fixture(async () => {
      sent++;
      return text();
    });
    await expect(
      provider.chat(messages, { ...options, toolChoice: { tool: 'unregistered' } }),
    ).rejects.toThrow();
    await expect(
      provider.chat(messages, { executionId: 'empty', toolChoice: 'required' }),
    ).rejects.toThrow();
    expect(sent).toBe(0);
    await expect(
      provider.chat(messages, { ...options, toolChoice: 'none' }),
    ).resolves.toMatchObject({ content: 'ok' });
    expect(sent).toBe(1);
  });

  it('holds separate wire choices for overlapping executions on the same provider', async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const { provider } = fixture(async (_url, init) => {
      const wire = JSON.parse(String(init?.body));
      if (wire.tool_choice === 'none') return modelReply([], false);
      entered.resolve();
      await finish.promise;
      return modelReply(['lookup'], false);
    });
    const selected = provider.chat(messages, {
      ...options,
      executionId: 'selected',
      toolChoice: { tool: 'lookup' },
    });
    await entered.promise;
    try {
      await expect(
        provider.chat(messages, { ...options, executionId: 'text', toolChoice: 'none' }),
      ).resolves.toMatchObject({ content: 'ok' });
    } finally {
      finish.resolve();
    }
    await expect(selected).resolves.toMatchObject({
      toolCalls: [{ function: { name: 'lookup' } }],
    });
  });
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

  it('keeps a delayed not-dispatched 429 followed by same-ID 409 uncertain across restart', async () => {
    const denied = Promise.withResolvers<void>();
    const releaseDenial = Promise.withResolvers<void>();
    const committed = new Set<string>();
    const sent: { id: string; body: Buffer }[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const bytes of req) chunks.push(bytes);
      const id = req.headers['idempotency-key'] as string;
      sent.push({ id, body: Buffer.concat(chunks) });
      if (sent.length === 1) {
        denied.resolve();
        await releaseDenial.promise;
        res
          .writeHead(429, { 'Idempotency-Key': id, 'X-Robota-Operation-Status': 'not-dispatched' })
          .end();
      } else {
        res.writeHead(committed.has(id) ? 409 : 200).end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Fixture did not start');
      const baseURL = 'http://127.0.0.1:' + address.port + '/v1';
      const { provider, dir } = fixture(fetch, { baseURL });
      const rejected = expect(provider.chat(messages, options)).rejects.toThrow(
        'Managed model operation could not be verified',
      );
      await denied.promise;
      // A different same-ID attempt can commit before the relay's old denial reaches this client.
      committed.add(sent[0].id);
      releaseDenial.resolve();
      await rejected;
      expect(sent).toHaveLength(2);
      expect(sent[0].id).toMatch(/^[a-f0-9-]{36}$/);
      expect(sent[1]).toEqual(sent[0]);
      await expect(provider.chat(messages, { executionId: 'new' })).rejects.toThrow();
      provider.closeJournal();
      const stateDir = join(dir, 'model-operations');
      const db = new ManagedOperationStore(stateDir);
      try {
        expect(db.inspect(sent[0].id)).toMatchObject({ status: 'uncertain', attempts: 2 });
      } finally {
        db.close();
      }
      const fresh = createManagedOpenAIProvider({
        stateDir,
        baseURL,
        model: 'approved',
        apiKey: 'private-provider-key',
      });
      cleanups.push(() => fresh.closeJournal());
      await expect(fresh.chat(messages, { executionId: 'after-restart' })).rejects.toThrow();
      expect(sent).toHaveLength(2);
    } finally {
      releaseDenial.resolve();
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
      provider.chat([...messages, result, { ...tool, metadata: {} }], options),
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

  it('sends a recorded tool failure as a new inference and keeps admitting later runs', async () => {
    const sent: string[] = [];
    const { provider, dir } = fixture(async (_url, init) => {
      sent.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return sent.length === 1 ? modelReply(['lookup'], false) : text();
    });
    const result = await provider.chat(messages, options);
    expect(result.role === 'assistant' && result.toolCalls?.map((tool) => tool.id)).toEqual([
      'call_0',
    ]);
    const failure: TUniversalMessage = {
      id: 't',
      timestamp: new Date(),
      state: 'complete',
      role: 'tool',
      content: 'Error: record not found',
      toolCallId: 'call_0',
      metadata: { success: false, error: 'record not found' },
    };
    expect((await provider.chat([...messages, result, failure], options)).content).toBe('ok');
    expect((await provider.chat(messages, { executionId: 'later' })).content).toBe('ok');
    expect(new Set(sent).size).toBe(3);
    provider.closeJournal();
    const db = new ManagedOperationStore(join(dir, 'model-operations'));
    try {
      expect(db.listUnresolved()).toEqual([]);
    } finally {
      db.close();
    }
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
