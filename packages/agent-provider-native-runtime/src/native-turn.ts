import { isUniversalValueEqual } from '@robota-sdk/agent-core';

import type {
  CanUseTool,
  HookCallback,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  IManagedToolReceipt,
  IManagedTurnHost,
  IToolCall,
  ITokenUsage,
  TManagedToolBatch,
  TManagedTurnResult,
  TUniversalValue,
} from '@robota-sdk/agent-core';

import { toolResultText, type IHostToolCall } from './host-tool-server.js';
import { PINNED_NATIVE_RUNTIME } from './native-executable.js';
import { refusal } from './refusal.js';
import {
  HOST_TOOL_SERVER_NAME,
  type IToolNameEntry,
  type IToolNameMapping,
} from './tool-name-mapping.js';

type TStreamEvent = Extract<SDKMessage, { type: 'stream_event' }>['event'];
type TPlainObject = Record<string, TUniversalValue>;

interface IAssembledBlock {
  kind: 'text' | 'tool' | 'thinking';
  text: string;
  id?: string;
  name?: string;
  json: string;
  input?: TPlainObject;
}

interface IAssembledMessage {
  id: string;
  blocks: Map<number, IAssembledBlock>;
  inputTokens: number;
  outputTokens: number;
}

/** One native call the host admitted, and how far it got through the native protocol. */
interface IAdmittedCall {
  readonly entry: IToolNameEntry;
  readonly input: TPlainObject;
  readonly receipt: Promise<IManagedToolReceipt>;
  approved: boolean;
  handled: boolean;
  delivered: boolean;
}

interface IDeferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

function deferred(): IDeferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  // A waiter nobody awaits must not surface as an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function plainObject(value: unknown): TPlainObject | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  try {
    return structuredClone(value) as TPlainObject;
  } catch {
    return undefined;
  }
}

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * One managed turn on one native process. Every native report is checked against the host's own
 * record before the turn may succeed, and the first violation is latched: from then on the turn
 * fails, whatever the native runtime later reports.
 */
export class NativeTurn {
  readonly abortController = new AbortController();
  readonly #provider: string;
  readonly #mapping: IToolNameMapping;
  readonly #host: IManagedTurnHost;
  readonly #calls = new Map<string, IAdmittedCall>();
  readonly #admissions = new Map<string, IDeferred>();
  readonly #reported = new Map<string, { name: string; input: unknown }>();
  readonly #messageIds = new Set<string>();
  readonly #ended = deferred();
  readonly #pending: Promise<unknown>[] = [];
  #failure: { error: unknown } | undefined;
  #inventoryVerified = false;
  #current: IAssembledMessage | undefined;
  #final: { id: string; text: string } | undefined;
  #result: Extract<SDKMessage, { type: 'result' }> | undefined;

  constructor(provider: string, mapping: IToolNameMapping, host: IManagedTurnHost) {
    this.#provider = provider;
    this.#mapping = mapping;
    this.#host = host;
    const onAbort = (): void => this.latch(host.signal.reason ?? new Error('Managed turn aborted'));
    if (host.signal.aborted) onAbort();
    else host.signal.addEventListener('abort', onAbort, { once: true });
  }

  get failed(): boolean {
    return this.#failure !== undefined;
  }

  /** Record the first failure, stop the native process and release every waiter. */
  latch(error: unknown): void {
    if (this.#failure !== undefined) return;
    this.#failure = { error };
    for (const waiter of this.#admissions.values()) waiter.reject(error);
    this.#ended.resolve();
    this.abortController.abort(error);
  }

  #refuse(reason: string): void {
    this.latch(refusal(this.#provider, reason));
  }

  /** The single user message, held open until the turn ends so the process keeps its input. */
  async *prompt(text: string): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
    await this.#ended.promise;
  }

  readonly canUseTool: CanUseTool = async (toolName, input, options): Promise<PermissionResult> => {
    const deny = (message: string): PermissionResult => ({
      behavior: 'deny',
      message,
      interrupt: true,
    });
    const entry = this.#mapping.byNative(toolName);
    if (entry === undefined) {
      this.#refuse(`the native runtime asked to run ${toolName}, which the host did not offer`);
      return deny('This tool is not available.');
    }
    if (
      options.agentID !== undefined ||
      (options.mcpServer !== undefined &&
        (options.mcpServer.name !== HOST_TOOL_SERVER_NAME || options.mcpServer.source !== 'sdk'))
    ) {
      this.#refuse(`a permission request for ${toolName} did not come from the host tool server`);
      return deny('This tool is not available.');
    }
    const id = options.toolUseID;
    if (typeof id !== 'string' || id.length === 0) {
      this.#refuse('a permission request carries no native call identity');
      return deny('The call has no identity.');
    }
    try {
      await this.#admission(id).promise;
    } catch {
      return deny('The turn has ended.');
    }
    const call = this.#calls.get(id);
    if (
      call === undefined ||
      call.entry !== entry ||
      !isUniversalValueEqual(call.input, plainObject(input))
    ) {
      this.#refuse(`the permission request for native call ${id} differs from the admitted frame`);
      return deny('The call differs from the admitted frame.');
    }
    if (call.approved) {
      this.#refuse(`native call ${id} asked for permission twice`);
      return deny('The call was already approved.');
    }
    call.approved = true;
    return { behavior: 'allow', updatedInput: structuredClone(call.input), toolUseID: id };
  };

  readonly preToolUse: HookCallback = async (input) => {
    if (
      input.hook_event_name === 'PreToolUse' &&
      this.#mapping.byNative(input.tool_name) !== undefined
    )
      return {};
    this.#refuse(
      `the native runtime started ${'tool_name' in input ? String(input.tool_name) : 'a tool'}, which the host did not offer`,
    );
    return {
      continue: false,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'This tool is not available.',
      },
    };
  };

  /** A host tool call from the native runtime, answered only with the host's settled receipt. */
  readonly handleToolCall = async (request: IHostToolCall): Promise<CallToolResult> => {
    const refused = (reason: string): CallToolResult => {
      this.#refuse(reason);
      return { isError: true, content: [{ type: 'text', text: 'The host refused this call.' }] };
    };
    const entry = this.#mapping.byServer(request.serverName);
    if (entry === undefined)
      return refused(`a host tool call named an unknown tool ${request.serverName}`);
    const id = request.requestCallId;
    if (typeof id !== 'string' || id.length === 0)
      return refused('a host tool call arrived without its native call identity');
    if (request.handlerCallId !== undefined && request.handlerCallId !== id)
      return refused(`a host tool call carried two native call identities for ${id}`);
    const call = this.#calls.get(id);
    if (call === undefined) return refused(`host tool call ${id} was never admitted by the host`);
    if (!call.approved) return refused(`host tool call ${id} bypassed the permission gate`);
    if (call.entry !== entry || !isUniversalValueEqual(call.input, plainObject(request.arguments)))
      return refused(`host tool call ${id} differs from the admitted frame`);
    if (call.handled) return refused(`host tool call ${id} was delivered twice`);
    call.handled = true;
    let receipt: IManagedToolReceipt;
    try {
      receipt = await call.receipt;
    } catch {
      return {
        isError: true,
        content: [{ type: 'text', text: 'The host could not settle this call.' }],
      };
    }
    if (this.#failure !== undefined)
      return { isError: true, content: [{ type: 'text', text: 'The turn has ended.' }] };
    const { text, isError } = toolResultText(receipt.result);
    call.delivered = true;
    return { isError, content: [{ type: 'text', text }] };
  };

  #admission(id: string): IDeferred {
    let waiter = this.#admissions.get(id);
    if (waiter === undefined) {
      waiter = deferred();
      if (this.#failure !== undefined) waiter.reject(this.#failure.error);
      else if (this.#calls.has(id)) waiter.resolve();
      this.#admissions.set(id, waiter);
    }
    return waiter;
  }

  /** Consume one native message. Returns true once the turn is decided: a result or a latched failure. */
  observe(message: SDKMessage): boolean {
    if (this.#failure !== undefined) return true;
    if (
      'parent_tool_use_id' in message &&
      message.parent_tool_use_id !== null &&
      message.parent_tool_use_id !== undefined
    ) {
      this.#refuse('the native runtime started nested agent activity');
      return false;
    }
    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') this.#verifyInventory(message);
        else if (message.subtype === 'compact_boundary')
          this.#refuse(
            'the native runtime compacted its context, which the host journal cannot follow',
          );
        return false;
      case 'stream_event':
        if (!this.#inventoryVerified)
          this.#refuse('the native runtime streamed before its tool inventory was verified');
        else this.#stream(message.event);
        return false;
      case 'assistant':
        this.#reportAssistant(message.message.content);
        return false;
      case 'user':
        this.#reportToolResults(message.message.content);
        return false;
      case 'result':
        this.#result = message;
        this.#ended.resolve();
        return true;
      default:
        return false;
    }
  }

  #verifyInventory(init: Extract<SDKMessage, { type: 'system'; subtype: 'init' }>): void {
    const tools = new Set(init.tools);
    const expected = this.#mapping.nativeNames;
    const sameTools =
      tools.size === expected.size && [...tools].every((name) => expected.has(name));
    const servers = init.mcp_servers;
    const onlyHostServer =
      servers.length === 1 &&
      servers[0]!.name === HOST_TOOL_SERVER_NAME &&
      servers[0]!.status === 'connected' &&
      (servers[0]!.source === undefined || servers[0]!.source === 'sdk');
    if (init.claude_code_version !== PINNED_NATIVE_RUNTIME.executableVersion)
      return this.#refuse(`the native runtime reports version ${init.claude_code_version}`);
    if (!sameTools)
      return this.#refuse(
        `the native tool inventory is not the host's tools: ${[...tools].sort().join(', ')}`,
      );
    if (!onlyHostServer)
      return this.#refuse('the native runtime connected tool servers other than the host');
    if (init.plugins.length > 0)
      return this.#refuse(
        `the native runtime loaded plugins: ${init.plugins.map((plugin) => `${plugin.name} (${plugin.path})`).join(', ')}`,
      );
    if (init.permissionMode !== 'default')
      return this.#refuse(`the native permission mode is ${init.permissionMode}`);
    if (init.apiKeySource !== 'none')
      return this.#refuse(
        'the native runtime chose a credential other than the one this provider bound',
      );
    this.#inventoryVerified = true;
  }

  #stream(event: TStreamEvent): void {
    switch (event.type) {
      case 'message_start': {
        if (this.#current !== undefined)
          return this.#refuse('the native runtime interleaved two model messages');
        if (this.#final !== undefined)
          return this.#refuse('the native runtime continued after its final answer');
        const id = event.message.id;
        if (typeof id !== 'string' || id.length === 0 || this.#messageIds.has(id))
          return this.#refuse('a native model message has no unique identity');
        this.#messageIds.add(id);
        const usage = event.message.usage;
        this.#current = {
          id,
          blocks: new Map(),
          inputTokens:
            tokens(usage.input_tokens) +
            tokens(usage.cache_creation_input_tokens) +
            tokens(usage.cache_read_input_tokens),
          outputTokens: tokens(usage.output_tokens),
        };
        return;
      }
      case 'content_block_start': {
        const current = this.#open();
        if (current === undefined) return;
        const block = event.content_block;
        if (block.type === 'text')
          current.blocks.set(event.index, { kind: 'text', text: block.text, json: '' });
        else if (block.type === 'tool_use') {
          // Refused as soon as the name is known: the native runtime answers an unknown tool on its
          // own, possibly before the message ends.
          if (this.#mapping.byNative(block.name) === undefined)
            return this.#refuse(`the model asked for ${block.name}, which the host did not offer`);
          current.blocks.set(event.index, {
            kind: 'tool',
            text: '',
            id: block.id,
            name: block.name,
            json: '',
          });
        } else if (block.type === 'thinking' || block.type === 'redacted_thinking')
          current.blocks.set(event.index, { kind: 'thinking', text: '', json: '' });
        else this.#refuse(`the model used a provider-hosted capability (${block.type})`);
        return;
      }
      case 'content_block_delta': {
        const block = this.#open()?.blocks.get(event.index);
        if (block === undefined) return this.#refuse('a native stream delta has no open block');
        const delta = event.delta;
        if (delta.type === 'text_delta' && block.kind === 'text') block.text += delta.text;
        else if (delta.type === 'input_json_delta' && block.kind === 'tool')
          block.json += delta.partial_json;
        else if (delta.type === 'thinking_delta' && block.kind === 'thinking')
          this.#track(
            this.#host.emit({
              kind: 'thinking-delta',
              frameId: this.#current!.id,
              text: delta.thinking,
            }),
          );
        else if (delta.type !== 'signature_delta')
          this.#refuse(`the native stream sent an unexpected ${delta.type}`);
        return;
      }
      case 'content_block_stop': {
        const block = this.#open()?.blocks.get(event.index);
        if (block === undefined) return this.#refuse('a native stream block ended before it began');
        if (block.kind === 'tool') {
          let parsed: unknown;
          try {
            parsed = block.json.trim() === '' ? {} : JSON.parse(block.json);
          } catch {
            return this.#refuse(`native call ${block.id} has unreadable arguments`);
          }
          const input = plainObject(parsed);
          if (input === undefined)
            return this.#refuse(`native call ${block.id} has non-object arguments`);
          block.input = input;
        }
        return;
      }
      case 'message_delta': {
        const current = this.#open();
        if (current !== undefined && event.usage.output_tokens !== undefined)
          current.outputTokens = tokens(event.usage.output_tokens);
        return;
      }
      case 'message_stop': {
        const current = this.#open();
        if (current === undefined) return;
        this.#current = undefined;
        this.#complete(current);
        return;
      }
      default:
        return;
    }
  }

  #open(): IAssembledMessage | undefined {
    if (this.#current === undefined)
      this.#refuse('a native stream event arrived outside a model message');
    return this.#current;
  }

  #track(promise: Promise<unknown>): void {
    this.#pending.push(promise);
    promise.catch((error: unknown) => this.latch(error));
  }

  #complete(message: IAssembledMessage): void {
    const blocks = [...message.blocks.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, block]) => block);
    const text = blocks
      .filter((block) => block.kind === 'text')
      .map((block) => block.text)
      .join('');
    const usage: ITokenUsage = {
      promptTokens: message.inputTokens,
      completionTokens: message.outputTokens,
      totalTokens: message.inputTokens + message.outputTokens,
    };
    if (usage.totalTokens > 0)
      this.#track(this.#host.emit({ kind: 'usage', frameId: message.id, usage }));
    const tools = blocks.filter((block) => block.kind === 'tool');
    if (tools.length === 0) {
      this.#final = { id: message.id, text };
      return;
    }
    const calls: { id: string; entry: IToolNameEntry; input: TPlainObject }[] = [];
    for (const block of tools) {
      const entry = this.#mapping.byNative(block.name ?? '');
      if (entry === undefined)
        return this.#refuse(
          `the model asked for ${block.name ?? 'an unnamed tool'}, which the host did not offer`,
        );
      if (typeof block.id !== 'string' || block.id.length === 0 || block.input === undefined)
        return this.#refuse('a native call has no identity or arguments');
      if (this.#calls.has(block.id) || calls.some((call) => call.id === block.id))
        return this.#refuse(`native call identity ${block.id} was used twice`);
      const reported = this.#reported.get(block.id);
      if (
        reported !== undefined &&
        (reported.name !== block.name ||
          !isUniversalValueEqual(plainObject(reported.input), block.input))
      )
        return this.#refuse(`native call ${block.id} was reported two ways`);
      calls.push({ id: block.id, entry, input: block.input });
    }
    const batch: TManagedToolBatch = {
      id: message.id,
      role: 'assistant',
      content: text,
      state: 'complete',
      timestamp: new Date(),
      toolCalls: calls.map((call): IToolCall => ({
        id: call.id,
        type: 'function',
        function: { name: call.entry.host, arguments: JSON.stringify(call.input) },
      })) as TManagedToolBatch['toolCalls'],
    };
    const receipts = this.#host.execute(batch);
    this.#track(receipts);
    for (const call of calls) {
      const receipt = receipts.then((settled) => {
        const match = settled.find((candidate) => candidate.toolCallId === call.id);
        if (match === undefined)
          throw refusal(this.#provider, `the host returned no receipt for ${call.id}`);
        return match;
      });
      receipt.catch(() => undefined);
      this.#calls.set(call.id, {
        entry: call.entry,
        input: call.input,
        receipt,
        approved: false,
        handled: false,
        delivered: false,
      });
      this.#admission(call.id).resolve();
    }
  }

  #reportAssistant(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const block of content as {
      type?: unknown;
      id?: unknown;
      name?: unknown;
      input?: unknown;
    }[]) {
      if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
      const name = typeof block.name === 'string' ? block.name : '';
      const admitted = this.#calls.get(block.id);
      if (
        admitted !== undefined &&
        (admitted.entry.native !== name ||
          !isUniversalValueEqual(admitted.input, plainObject(block.input)))
      )
        return this.#refuse(`native call ${block.id} was reported two ways`);
      this.#reported.set(block.id, { name, input: block.input });
    }
  }

  #reportToolResults(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const block of content as { type?: unknown; tool_use_id?: unknown }[]) {
      if (block.type !== 'tool_result') continue;
      const call =
        typeof block.tool_use_id === 'string' ? this.#calls.get(block.tool_use_id) : undefined;
      if (call === undefined || !call.delivered)
        return this.#refuse(
          `the native runtime answered call ${String(block.tool_use_id)} without the host's result`,
        );
    }
  }

  /** The turn's outcome once the native result arrived or the stream ended. */
  async outcome(): Promise<TManagedTurnResult> {
    await Promise.allSettled(this.#pending);
    if (this.#failure !== undefined) throw this.#failure.error;
    const result = this.#result;
    if (result === undefined)
      throw refusal(this.#provider, 'the native runtime ended without a result');
    if (result.subtype !== 'success' || result.is_error)
      throw refusal(this.#provider, `the native runtime ended the turn with ${result.subtype}`);
    for (const [id, call] of this.#calls)
      if (!call.delivered)
        throw refusal(
          this.#provider,
          `the native runtime ended before receiving the host result for ${id}`,
        );
    const final = this.#final;
    if (final === undefined || final.text.trim().length === 0)
      throw refusal(this.#provider, 'the native runtime ended without a final answer');
    if (result.result.trim() !== final.text.trim())
      throw refusal(this.#provider, 'the native result differs from its streamed final answer');
    return {
      id: final.id,
      role: 'assistant',
      content: final.text,
      timestamp: new Date(),
      state: 'complete',
    };
  }
}
