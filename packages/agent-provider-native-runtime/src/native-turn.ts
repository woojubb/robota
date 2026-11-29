import { isUniversalValueEqual } from '@robota-sdk/agent-core';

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

import type {
  INativeUserMessage,
  IToolServerResult,
  TNativeCanUseTool,
  TNativeHookCallback,
  TNativePermissionResult,
} from './native-sdk.js';

type TPlainObject = Record<string, TUniversalValue>;
type TRecord = Record<string, unknown>;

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

function record(value: unknown): TRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as TRecord)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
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

function sameObject(left: TPlainObject, right: unknown): boolean {
  const other = plainObject(right);
  return other !== undefined && isUniversalValueEqual(left, other);
}

/** The answer to any call after the turn failed: nothing reaches the model after the latch. */
const TURN_ENDED: IToolServerResult = {
  isError: true,
  content: [{ type: 'text', text: 'The turn has ended.' }],
};

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * One managed turn on one native process. Native messages arrive untyped; each is checked against
 * the host's own record before the turn may succeed, and the first violation is latched: from then
 * on the turn fails, whatever the native runtime later reports.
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
  #result: { subtype: string | undefined; isError: boolean; text: string | undefined } | undefined;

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
  async *prompt(content: string): AsyncGenerator<INativeUserMessage> {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
    await this.#ended.promise;
  }

  readonly canUseTool: TNativeCanUseTool = async (toolName, input, options) => {
    const deny = (message: string): TNativePermissionResult => ({
      behavior: 'deny',
      message,
      interrupt: true,
    });
    if (this.#failure !== undefined) return deny('The turn has ended.');
    const entry = this.#mapping.byNative(toolName);
    if (entry === undefined) {
      this.#refuse(`the native runtime asked to run ${toolName}, which the host did not offer`);
      return deny('This tool is not available.');
    }
    const server = options.mcpServer;
    if (
      options.agentID !== undefined ||
      (server !== undefined && (server.name !== HOST_TOOL_SERVER_NAME || server.source !== 'sdk'))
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
    if (call === undefined || call.entry !== entry || !sameObject(call.input, input)) {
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

  readonly preToolUse: TNativeHookCallback = async (input) => {
    const hook = record(input);
    const name = text(hook?.['tool_name']);
    if (
      this.#failure === undefined &&
      hook?.['hook_event_name'] === 'PreToolUse' &&
      name !== undefined &&
      this.#mapping.byNative(name) !== undefined
    )
      return {};
    this.#refuse(`the native runtime started ${name ?? 'a tool'}, which the host did not offer`);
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
  readonly handleToolCall = async (request: IHostToolCall): Promise<IToolServerResult> => {
    const refused = (reason: string): IToolServerResult => {
      this.#refuse(reason);
      return { isError: true, content: [{ type: 'text', text: 'The host refused this call.' }] };
    };
    if (this.#failure !== undefined) return TURN_ENDED;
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
    if (call.entry !== entry || !sameObject(call.input, request.arguments))
      return refused(`host tool call ${id} differs from the admitted frame`);
    if (call.handled) return refused(`host tool call ${id} was delivered twice`);
    call.handled = true;
    let receipt: IManagedToolReceipt;
    try {
      receipt = await call.receipt;
    } catch (error) {
      // Already latched where the receipt failed; latching again keeps the first cause.
      this.latch(error);
      return {
        isError: true,
        content: [{ type: 'text', text: 'The host could not settle this call.' }],
      };
    }
    if (this.#failure !== undefined) return TURN_ENDED;
    const settled = toolResultText(receipt.result);
    call.delivered = true;
    return { isError: settled.isError, content: [{ type: 'text', text: settled.text }] };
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
  observe(value: unknown): boolean {
    if (this.#failure !== undefined) return true;
    const message = record(value);
    if (message === undefined) {
      this.#refuse('the native runtime sent a message that is not an object');
      return true;
    }
    const parent = message['parent_tool_use_id'];
    if (parent !== undefined && parent !== null) {
      this.#refuse('the native runtime started nested agent activity');
      return true;
    }
    switch (message['type']) {
      case 'system':
        if (message['subtype'] === 'init') this.#verifyInventory(message);
        else if (message['subtype'] === 'compact_boundary')
          this.#refuse(
            'the native runtime compacted its context, which the host journal cannot follow',
          );
        break;
      case 'stream_event':
        if (!this.#inventoryVerified)
          this.#refuse('the native runtime streamed before its tool inventory was verified');
        else this.#stream(record(message['event']));
        break;
      case 'assistant':
        this.#reportAssistant(record(message['message'])?.['content']);
        break;
      case 'user':
        this.#reportToolResults(record(message['message'])?.['content']);
        break;
      case 'result':
        this.#result = {
          subtype: text(message['subtype']),
          isError: message['is_error'] === true,
          text: text(message['result']),
        };
        this.#ended.resolve();
        return true;
      default:
        break;
    }
    return this.#failure !== undefined;
  }

  #verifyInventory(init: TRecord): void {
    const reported = init['tools'];
    const tools = Array.isArray(reported) ? reported : [];
    const expected = this.#mapping.nativeNames;
    const sameTools =
      tools.length === expected.size &&
      tools.every((name) => typeof name === 'string' && expected.has(name)) &&
      new Set(tools).size === tools.length;
    const servers = Array.isArray(init['mcp_servers']) ? init['mcp_servers'].map(record) : [];
    const server = servers[0];
    const onlyHostServer =
      servers.length === 1 &&
      server?.['name'] === HOST_TOOL_SERVER_NAME &&
      server['status'] === 'connected' &&
      (server['source'] === undefined || server['source'] === 'sdk');
    const plugins = Array.isArray(init['plugins']) ? init['plugins'].map(record) : undefined;
    const version = text(init['claude_code_version']);
    if (version !== PINNED_NATIVE_RUNTIME.executableVersion)
      return this.#refuse(`the native runtime reports version ${version ?? 'none'}`);
    if (!sameTools)
      return this.#refuse(
        `the native tool inventory is not the host's tools: ${tools.map(String).sort().join(', ')}`,
      );
    if (!onlyHostServer)
      return this.#refuse('the native runtime connected tool servers other than the host');
    if (plugins === undefined || plugins.length > 0)
      return this.#refuse(
        `the native runtime loaded plugins: ${(plugins ?? []).map((plugin) => `${String(plugin?.['name'])} (${String(plugin?.['path'])})`).join(', ')}`,
      );
    if (init['permissionMode'] !== 'default')
      return this.#refuse(`the native permission mode is ${String(init['permissionMode'])}`);
    if (init['apiKeySource'] !== 'none')
      return this.#refuse(
        'the native runtime chose a credential other than the one this provider bound',
      );
    this.#inventoryVerified = true;
  }

  #stream(event: TRecord | undefined): void {
    const index = typeof event?.['index'] === 'number' ? event['index'] : -1;
    switch (event?.['type']) {
      case 'message_start': {
        if (this.#current !== undefined)
          return this.#refuse('the native runtime interleaved two model messages');
        if (this.#final !== undefined)
          return this.#refuse('the native runtime continued after its final answer');
        const message = record(event['message']);
        const id = text(message?.['id']);
        if (id === undefined || id.length === 0 || this.#messageIds.has(id))
          return this.#refuse('a native model message has no unique identity');
        this.#messageIds.add(id);
        const usage = record(message?.['usage']);
        this.#current = {
          id,
          blocks: new Map(),
          inputTokens:
            tokens(usage?.['input_tokens']) +
            tokens(usage?.['cache_creation_input_tokens']) +
            tokens(usage?.['cache_read_input_tokens']),
          outputTokens: tokens(usage?.['output_tokens']),
        };
        return;
      }
      case 'content_block_start': {
        const current = this.#open();
        if (current === undefined) return;
        const block = record(event['content_block']);
        const type = text(block?.['type']);
        if (type === 'text')
          current.blocks.set(index, { kind: 'text', text: text(block?.['text']) ?? '', json: '' });
        else if (type === 'tool_use') {
          const name = text(block?.['name']) ?? '';
          // Refused as soon as the name is known: the native runtime answers an unknown tool on its
          // own, possibly before the message ends.
          if (this.#mapping.byNative(name) === undefined)
            return this.#refuse(`the model asked for ${name}, which the host did not offer`);
          current.blocks.set(index, {
            kind: 'tool',
            text: '',
            id: text(block?.['id']),
            name,
            json: '',
          });
        } else if (type === 'thinking' || type === 'redacted_thinking')
          current.blocks.set(index, { kind: 'thinking', text: '', json: '' });
        else this.#refuse(`the model used a provider-hosted capability (${String(type)})`);
        return;
      }
      case 'content_block_delta': {
        const block = this.#open()?.blocks.get(index);
        if (block === undefined) return this.#refuse('a native stream delta has no open block');
        const delta = record(event['delta']);
        const type = text(delta?.['type']);
        if (type === 'text_delta' && block.kind === 'text')
          block.text += text(delta?.['text']) ?? '';
        else if (type === 'input_json_delta' && block.kind === 'tool')
          block.json += text(delta?.['partial_json']) ?? '';
        else if (type === 'thinking_delta' && block.kind === 'thinking')
          this.#track(
            this.#host.emit({
              kind: 'thinking-delta',
              frameId: this.#current!.id,
              text: text(delta?.['thinking']) ?? '',
            }),
          );
        else if (type !== 'signature_delta')
          this.#refuse(`the native stream sent an unexpected ${String(type)}`);
        return;
      }
      case 'content_block_stop': {
        const block = this.#open()?.blocks.get(index);
        if (block === undefined) return this.#refuse('a native stream block ended before it began');
        if (block.kind === 'tool') {
          let parsed: unknown;
          try {
            parsed = block.json.trim() === '' ? {} : JSON.parse(block.json);
          } catch {
            return this.#refuse(`native call ${String(block.id)} has unreadable arguments`);
          }
          const input = plainObject(parsed);
          if (input === undefined)
            return this.#refuse(`native call ${String(block.id)} has non-object arguments`);
          block.input = input;
        }
        return;
      }
      case 'message_delta': {
        const current = this.#open();
        const output = record(event['usage'])?.['output_tokens'];
        if (current !== undefined && output !== undefined && output !== null)
          current.outputTokens = tokens(output);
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
    const content = blocks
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
      this.#final = { id: message.id, text: content };
      return;
    }
    const calls: { id: string; entry: IToolNameEntry; input: TPlainObject }[] = [];
    for (const block of tools) {
      const entry = this.#mapping.byNative(block.name ?? '');
      if (entry === undefined)
        return this.#refuse(
          `the model asked for ${block.name ?? 'an unnamed tool'}, which the host did not offer`,
        );
      if (block.id === undefined || block.id.length === 0 || block.input === undefined)
        return this.#refuse('a native call has no identity or arguments');
      if (this.#calls.has(block.id) || calls.some((call) => call.id === block.id))
        return this.#refuse(`native call identity ${block.id} was used twice`);
      const reported = this.#reported.get(block.id);
      if (
        reported !== undefined &&
        (reported.name !== block.name || !sameObject(block.input, reported.input))
      )
        return this.#refuse(`native call ${block.id} was reported two ways`);
      calls.push({ id: block.id, entry, input: block.input });
    }
    const batch: TManagedToolBatch = {
      id: message.id,
      role: 'assistant',
      content,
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
        if (match === undefined) {
          const missing = refusal(this.#provider, `the host returned no receipt for ${call.id}`);
          this.latch(missing);
          throw missing;
        }
        return match;
      });
      // A failed receipt is latched where it fails; the handler only learns that it failed.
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
    for (const value of content) {
      const block = record(value);
      const id = text(block?.['id']);
      if (block?.['type'] !== 'tool_use' || id === undefined) continue;
      const name = text(block['name']) ?? '';
      const admitted = this.#calls.get(id);
      if (
        admitted !== undefined &&
        (admitted.entry.native !== name || !sameObject(admitted.input, block['input']))
      )
        return this.#refuse(`native call ${id} was reported two ways`);
      this.#reported.set(id, { name, input: block['input'] });
    }
  }

  #reportToolResults(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const value of content) {
      const block = record(value);
      if (block?.['type'] !== 'tool_result') continue;
      const id = text(block['tool_use_id']);
      const call = id === undefined ? undefined : this.#calls.get(id);
      if (call === undefined || !call.delivered)
        return this.#refuse(
          `the native runtime answered call ${String(id)} without the host's result`,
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
    if (result.subtype !== 'success' || result.isError)
      throw refusal(
        this.#provider,
        `the native runtime ended the turn with ${String(result.subtype)}`,
      );
    for (const [id, call] of this.#calls)
      if (!call.delivered)
        throw refusal(
          this.#provider,
          `the native runtime ended before receiving the host result for ${id}`,
        );
    const final = this.#final;
    if (final === undefined || final.text.trim().length === 0)
      throw refusal(this.#provider, 'the native runtime ended without a final answer');
    if (result.text === undefined || result.text.trim() !== final.text.trim())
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
