import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import { requireTimerLimit } from '@robota-sdk/agent-core';
import type { IChatOptions, IToolCall, TUniversalMessage } from '@robota-sdk/agent-core';
import { ManagedOperationStore } from './managed-operation-store';
import { ManagedReply } from './managed-reply';
import { OpenAIProvider } from './provider';

export interface IManagedOpenAIOptions {
  /** Private ledger directory for this instance. */
  stateDir: string;
  apiKey: string;
  baseURL: string;
  model: string;
  /**
   * Request timeout of the client in milliseconds, from 1 to 2147483647; anything else is refused
   * when the provider is made. Default: the client's own.
   */
  timeout?: number;
  parallelToolCalls?: boolean;
  credentialGeneration?: string;
  fetch?: typeof fetch;
}

interface IInvocation {
  id: string;
  executionId?: string;
  requiresTool: boolean;
  toolPolicy?: { names: ReadonlySet<string>; minimum: number; maximum: number };
  predecessor?: { operationId: string; toolIds: string[] };
  reply: ManagedReply;
  admitted: boolean;
  settled: boolean;
}

interface IPendingTools {
  operationId: string;
  toolIds: string[];
  digest: string;
}

const failed = (): Error => new Error('Managed model operation could not be verified');

interface IWireRequest {
  model?: unknown;
  stream?: unknown;
  tools?: { type: string; function: { name: string } }[];
  tool_choice?: 'none' | 'auto' | 'required' | { type: string; function: { name: string } };
  parallel_tool_calls?: boolean;
}

function wireToolPolicy(
  wire: IWireRequest,
  requiresTool: boolean,
): NonNullable<IInvocation['toolPolicy']> {
  const names = new Set<string>();
  for (const tool of wire.tools ?? []) {
    const name = tool.function?.name;
    if (tool.type !== 'function' || typeof name !== 'string' || !name.trim() || names.has(name))
      throw failed();
    names.add(name);
  }
  if (wire.parallel_tool_calls !== undefined && typeof wire.parallel_tool_calls !== 'boolean')
    throw failed();
  const choice = wire.tool_choice;
  const maximum = wire.parallel_tool_calls === false ? 1 : Infinity;
  if (choice === 'required') {
    if (!names.size) throw failed();
    return { names, minimum: 1, maximum };
  }
  if (choice && typeof choice === 'object') {
    const forced = choice.function?.name;
    if (choice.type !== 'function' || !names.has(forced)) throw failed();
    return { names: new Set([forced]), minimum: 1, maximum: 1 };
  }
  // The adapter omits tool_choice when every schema is quarantined.
  if (requiresTool || (choice !== undefined && choice !== 'auto' && choice !== 'none'))
    throw failed();
  return { names, minimum: 0, maximum: choice === 'none' ? 0 : maximum };
}

function callsDigest(calls: readonly IToolCall[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        calls.map((call) => [call.id, call.type, call.function.name, call.function.arguments]),
      ),
    )
    .digest('hex');
}

function continuation(
  messages: TUniversalMessage[],
  pending?: IPendingTools,
): IInvocation['predecessor'] {
  if (!pending) {
    if (messages.at(-1)?.role === 'tool') throw failed();
    return undefined;
  }
  const assistantIndex = messages.length - pending.toolIds.length - 1;
  const assistant = messages[assistantIndex];
  if (
    assistant?.role !== 'assistant' ||
    assistant.state !== 'complete' ||
    !assistant.toolCalls ||
    callsDigest(assistant.toolCalls) !== pending.digest
  )
    throw failed();
  const remaining = new Map(assistant.toolCalls.map((call) => [call.id, call.function.name]));
  for (const message of messages.slice(assistantIndex + 1)) {
    if (
      message.role !== 'tool' ||
      message.state !== 'complete' ||
      // A recorded failure is a settled local outcome; only an unrecorded result is uncertain.
      typeof message.metadata?.success !== 'boolean' ||
      (message.name !== undefined && message.name !== remaining.get(message.toolCallId)) ||
      !remaining.delete(message.toolCallId)
    )
      throw failed();
  }
  if (remaining.size) throw failed();
  return { operationId: pending.operationId, toolIds: pending.toolIds };
}

function relayEndpoint(value: string): URL {
  if (!URL.canParse(value)) throw failed();
  const base = new URL(value);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname);
  if (
    (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw failed();
  base.pathname = base.pathname.replace(/\/$/u, '') + '/chat/completions';
  return base;
}

/** The OpenAI SDK sends only through this relay. Unproven transport errors disable further dispatch. */
export function createManagedOpenAIProvider(
  options: IManagedOpenAIOptions,
): OpenAIProvider & { closeJournal(): void } {
  const { stateDir, apiKey, model, credentialGeneration } = options;
  if (options.timeout !== undefined) requireTimerLimit('timeout', options.timeout);
  const endpoint = relayEndpoint(options.baseURL);
  const fetchRelay = options.fetch ?? globalThis.fetch;
  if (!apiKey.trim() || !model.trim()) throw failed();
  const scope = new AsyncLocalStorage<IInvocation>();
  const pending = new Map<string, IPendingTools>();
  let store: ManagedOperationStore | undefined;
  let active = 0;
  let closed = false;
  const ledger = (): ManagedOperationStore => (store ??= new ManagedOperationStore(stateDir));

  const guardedFetch: typeof fetch = async (resource, init) => {
    const op = scope.getStore();
    const url = resource instanceof Request ? resource.url : String(resource);
    if (
      !op ||
      op.admitted ||
      url !== endpoint.href ||
      init?.method !== 'POST' ||
      typeof init.body !== 'string'
    )
      throw failed();
    const body = init.body;
    const parsed = JSON.parse(body) as IWireRequest;
    if (parsed.model !== model) throw failed();
    op.toolPolicy = wireToolPolicy(parsed, op.requiresTool);
    const binding = {
      scope: op.executionId ?? op.id,
      credential: apiKey,
      credentialGeneration,
      endpoint: endpoint.href,
      model,
      body,
    };
    const db = ledger();
    db.admit(op.id, binding, op.predecessor);
    op.admitted = true;
    if (op.predecessor && op.executionId) pending.delete(op.executionId);
    for (let attempt = 0; attempt <= 1; attempt++) {
      if (attempt) db.authorizeRetry(op.id, binding);
      const response = await fetchRelay(endpoint.href, {
        method: 'POST',
        body,
        signal: init.signal,
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + apiKey,
          'Idempotency-Key': op.id,
        },
      });
      if (response.redirected || (response.url && response.url !== endpoint.href)) {
        await response.body?.cancel();
        throw failed();
      }
      if (
        (response.status === 429 || response.status === 503) &&
        response.headers.get('X-Robota-Operation-Status') === 'not-dispatched' &&
        response.headers.get('Idempotency-Key') === op.id
      ) {
        await response.body?.cancel();
        // The relay's denial was true at its commit. It cannot settle a concurrent same-ID send.
        if (attempt || init.signal?.aborted) throw failed();
        db.markRetryable(op.id);
        continue;
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw failed();
      }
      const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if (parsed.stream === true && response.body && contentType === 'text/event-stream') {
        return new Response(response.body.pipeThrough(op.reply.stream()), {
          headers: response.headers,
        });
      }
      if (parsed.stream === true || contentType !== 'application/json') {
        await response.body?.cancel();
        throw failed();
      }
      const json = await op.reply.json(response);
      return new Response(json, { headers: response.headers });
    }
    throw failed();
  };
  const client = new OpenAI({
    apiKey,
    baseURL: options.baseURL.replace(/\/$/u, ''),
    maxRetries: 0,
    logLevel: 'off',
    ...(options.timeout !== undefined && { timeout: options.timeout }),
    fetch: guardedFetch,
  });
  function begin(messages: TUniversalMessage[], chat?: IChatOptions): IInvocation {
    if (closed || chat?.signal?.aborted || (chat?.model !== undefined && chat.model !== model))
      throw failed();
    const executionId = chat?.executionId;
    if (
      (chat?.tools?.length && !executionId) ||
      (executionId !== undefined && (!executionId.trim() || executionId.length > 256))
    )
      throw failed();
    const op = {
      id: randomUUID(),
      executionId,
      requiresTool: chat?.toolChoice === 'required' || typeof chat?.toolChoice === 'object',
      admitted: false,
      settled: false,
      reply: new ManagedReply(),
      predecessor: continuation(messages, executionId ? pending.get(executionId) : undefined),
    };
    active++;
    return op;
  }
  function complete(op: IInvocation, calls: IToolCall[]): void {
    if (!op.admitted || callsDigest(op.reply.complete()) !== callsDigest(calls)) throw failed();
    const policy = op.toolPolicy;
    if (
      !policy ||
      calls.length < policy.minimum ||
      calls.length > policy.maximum ||
      calls.some((call) => !policy.names.has(call.function.name))
    )
      throw failed();
    if (calls.length) {
      if (!op.executionId) throw failed();
      const toolIds = calls.map((call) => call.id);
      ledger().finish(op.id, 'tool_pending', toolIds);
      pending.set(op.executionId, { operationId: op.id, toolIds, digest: callsDigest(calls) });
    } else {
      ledger().finish(op.id, 'completed');
    }
    op.settled = true;
  }
  function release(op: IInvocation): void {
    try {
      if (op.admitted && !op.settled) ledger().finish(op.id, 'uncertain');
    } catch {
      throw failed();
    } finally {
      active--;
      if (closed && !active) store?.close();
    }
  }
  class ManagedProvider extends OpenAIProvider {
    closeJournal(): void {
      closed = true;
      if (!active) store?.close();
    }
    override async chat(
      messages: TUniversalMessage[],
      chat?: IChatOptions,
    ): Promise<TUniversalMessage> {
      const input =
        chat?.executionId && pending.has(chat.executionId) ? structuredClone(messages) : messages;
      const op = begin(input, chat);
      try {
        const reply = await scope.run(op, () =>
          super.chat(input, {
            ...chat,
            onProviderNativeRawPayload: undefined,
          }),
        );
        if (chat?.signal?.aborted || reply.role !== 'assistant' || reply.state !== 'complete')
          throw failed();
        complete(op, reply.toolCalls ?? []);
        return reply;
      } catch {
        throw failed();
      } finally {
        release(op);
      }
    }
    override async *chatStream(
      messages: TUniversalMessage[],
      chat?: IChatOptions,
    ): AsyncIterable<TUniversalMessage> {
      const input =
        chat?.executionId && pending.has(chat.executionId) ? structuredClone(messages) : messages;
      const op = begin(input, chat);
      const iterable = super.chatStream(input, {
        ...chat,
        onProviderNativeRawPayload: undefined,
      });
      const stream = iterable[Symbol.asyncIterator]();
      let last: Extract<TUniversalMessage, { role: 'assistant' }> | undefined;
      try {
        for (;;) {
          const item = await scope.run(op, () => stream.next());
          if (item.done) break;
          if (chat?.signal?.aborted) throw failed();
          // The normal streaming parser exposes fragments of tool calls. Only text can leave here.
          if (item.value.role === 'assistant') {
            const { toolCalls: _calls, ...text } = item.value;
            last = { ...text, content: '' };
            if (text.content) yield { ...text, metadata: { ...text.metadata, isComplete: false } };
          }
        }
        if (chat?.signal?.aborted) throw failed();
        const calls = op.reply.complete();
        complete(op, calls);
        yield {
          id: randomUUID(),
          timestamp: new Date(),
          role: 'assistant',
          state: 'complete',
          ...last,
          content: calls.length ? null : '',
          metadata: {
            ...last?.metadata,
            finishReason: op.reply.finishReason,
            isStreamChunk: true,
            isComplete: true,
          },
          ...(calls.length ? { toolCalls: calls } : {}),
        };
      } catch {
        throw failed();
      } finally {
        try {
          await scope.run(op, () => stream.return?.());
        } finally {
          release(op);
        }
      }
    }
  }
  return new ManagedProvider({
    client,
    defaultModel: model,
    baseURL: options.baseURL,
    apiSurface: 'chat-completions',
    parallelToolCalls: options.parallelToolCalls,
  });
}
