import { setTimeout as delay } from 'node:timers/promises';

import { isUniversalValueEqual, sha256Hex } from '@robota-sdk/agent-core';

import type {
  IManagedToolReceipt,
  IManagedTurnHost,
  IToolCall,
  TManagedToolBatch,
  TUniversalValue,
} from '@robota-sdk/agent-core';

import { observedResult, type IHostToolCall } from './host-tool-server.js';
import { PINNED_NATIVE_RUNTIME } from './native-executable.js';
import {
  NATIVE_INTERRUPTION_MARKER,
  nativeSingleText,
  type INativeRestartPosition,
} from './native-restart.js';
import { refusal } from './refusal.js';
import {
  HOST_TOOL_SERVER_NAME,
  type IToolNameEntry,
  type IToolNameMapping,
} from './tool-name-mapping.js';

import type {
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
  usage: INativeMessageUsage;
}

interface INativeMessageUsage {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cacheReadTokens: number | undefined;
  cacheWriteTokens: number | undefined;
}

/** One native call the host admitted, and how far it got through the native protocol. */
interface IAdmittedCall {
  readonly entry: IToolNameEntry;
  readonly input: TPlainObject;
  readonly receipt: Promise<IManagedToolReceipt>;
  approved: boolean;
  handled: boolean;
  delivered: boolean;
  /** The host action the delivered receipt settled. */
  actionId?: string;
}

/** What a turn shares with the connection (one native process) it runs on. */
export interface INativeTurnConnection {
  /** Aborting it kills the native process at once. */
  readonly abortController: AbortController;
  /** Native model message identities seen on this connection; they stay unique across turns. */
  readonly messageIds: Set<string>;
  /** Whether a `system/init` of this connection already matched the host's tools. */
  inventoryVerified: boolean;
  verifiedNativeSessionId?: string;
  readonly expectedNativeSessionId?: string;
  readonly interruptGraceMs: number;
  readonly lateInterruptGraceMs: number;
  /** Ask the native runtime to stop only the running turn; the process stays alive. */
  interruptNative(): Promise<unknown>;
}

type TNativeApiRejectionStatus = 400 | 403 | 422;

interface INativeApiRejection {
  readonly kind: 'api-rejected';
  readonly position: INativeRestartPosition;
  readonly status: TNativeApiRejectionStatus;
}

/** The reply, or the cut-off text of an interrupted turn, under the model message's own identity. */
interface INativeReply {
  readonly id: string;
  readonly content: string;
}

type TNativeTurnOutcome =
  | { readonly kind: 'completed'; readonly reply: INativeReply }
  | INativeApiRejection
  | { readonly kind: 'interrupted'; readonly partial?: INativeReply };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

interface INativeCommand {
  readonly sessionId: string;
  readonly promptId: string;
}

interface ITerminalNativeCommand extends INativeCommand {
  readonly state: 'completed' | 'cancelled';
}

function hasFields(message: TRecord, fields: readonly string[]): boolean {
  return (
    Object.keys(message).length === fields.length &&
    fields.every((key) => Object.hasOwn(message, key))
  );
}

function matchesNativeCommand(
  value: unknown,
  expected: INativeCommand,
  states: readonly string[],
): boolean {
  const message = record(value);
  return (
    message !== undefined &&
    hasFields(message, ['type', 'state', 'session_id', 'command_uuid', 'uuid']) &&
    message['type'] === 'command_lifecycle' &&
    typeof message['state'] === 'string' &&
    states.includes(message['state']) &&
    message['session_id'] === expected.sessionId &&
    message['command_uuid'] === expected.promptId &&
    isUuid(message['uuid'])
  );
}

export function matchesTerminalNativeCommand(
  value: unknown,
  expected: ITerminalNativeCommand,
): boolean {
  return matchesNativeCommand(value, expected, [expected.state]);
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

/** The answer to a call the host did not deliver because the person cancelled the turn. */
const TURN_CANCELLED: IToolServerResult = {
  isError: true,
  content: [{ type: 'text', text: 'The turn was cancelled.' }],
};

/** The marker the native runtime puts into the conversation where a turn was interrupted. */
const INTERRUPT_MARKER = '[Request interrupted by user';

/** How the pinned executable ends a turn it stopped on request. */
const STOPPED_REASONS = new Set(['aborted_streaming', 'aborted_tools']);
const TERMINAL_ACKNOWLEDGEMENT_MS = 250;

function reportedTokens(previous: number | undefined, value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? Math.max(previous ?? 0, value)
    : previous;
}

/** Start and delta counts are cumulative snapshots of the same request. */
function nativeUsage(value: unknown, previous?: INativeMessageUsage): INativeMessageUsage {
  const usage = record(value);
  return {
    inputTokens: reportedTokens(previous?.inputTokens, usage?.['input_tokens']),
    outputTokens: reportedTokens(previous?.outputTokens, usage?.['output_tokens']),
    cacheReadTokens: reportedTokens(previous?.cacheReadTokens, usage?.['cache_read_input_tokens']),
    cacheWriteTokens: reportedTokens(
      previous?.cacheWriteTokens,
      usage?.['cache_creation_input_tokens'],
    ),
  };
}

/**
 * One managed turn on a native connection. Native messages arrive untyped; each is checked against
 * the host's own record before the turn may succeed, and the first violation is latched: from then
 * on the turn fails, whatever the native runtime later reports. A host abort of a healthy turn is
 * not a violation: it stops only the turn (the process stays), under stricter rules, and ends the
 * turn as interrupted once the native runtime confirmed the stop.
 */
export class NativeTurn {
  readonly #provider: string;
  readonly #mapping: IToolNameMapping;
  readonly #host: IManagedTurnHost;
  readonly #calls = new Map<string, IAdmittedCall>();
  readonly #admissions = new Map<string, IDeferred>();
  readonly #reported = new Map<string, { name: string; input: unknown }>();
  readonly #connection: INativeTurnConnection;
  readonly #sent: { uuid: string; expectedResultIndex: number | undefined };
  readonly #ended = deferred();
  readonly #frameIds: string[] = [];
  readonly #onAbort: () => void;
  readonly #pending = new Set<Promise<unknown>>();
  readonly #latched = deferred();
  readonly #terminalAcknowledged = deferred();
  /** Calls the native runtime reported as stopped by the cancel. */
  readonly #cut = new Set<string>();
  #interrupt: { readonly normalUntil: number; readonly stopBy: number; late: boolean } | undefined;
  #released = false;
  #graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The model message whose stream ended after the cancel; its text is the cut-off reply. */
  #cutMessage: IAssembledMessage | undefined;
  #failure: { error: unknown } | undefined;
  #current: IAssembledMessage | undefined;
  #final: { id: string; text: string } | undefined;
  #reportedAssistant?: { id: string; uuid: string; nativeSessionId: string };
  #interruptionAssistant: { id: string; uuid: string; content: string } | undefined;
  #interruptionMarker: string | undefined;
  #interruptionTail: 'block' | 'usage' | 'message' | 'closed' = 'closed';
  #apiErrorAssistant:
    | {
        readonly uuid: string;
        readonly sessionId: string;
        readonly status: TNativeApiRejectionStatus;
      }
    | undefined;
  #assistantCount = 0;
  #userCount = 0;
  #streamMessageCount = 0;
  #streamed = false;
  #toolActivity = false;
  #bookkeepingSessionId: string | undefined;
  #unexpectedRequest = false;
  #unrecognizedActivity = false;
  #resultIndexMatches = false;
  #apiErrorResult = false;
  #terminalCommand: ITerminalNativeCommand | undefined;
  #result:
    | {
        subtype: string | undefined;
        isError: boolean;
        text: string | undefined;
        terminalReason: string | undefined;
        nativeSessionId: string | undefined;
        uuid: string | undefined;
      }
    | undefined;

  constructor(
    provider: string,
    mapping: IToolNameMapping,
    host: IManagedTurnHost,
    connection: INativeTurnConnection,
    sent: { uuid: string; expectedResultIndex: number | undefined },
  ) {
    this.#provider = provider;
    this.#mapping = mapping;
    this.#host = host;
    this.#connection = connection;
    this.#sent = sent;
    this.#onAbort = (): void =>
      this.#cancel(host.signal.reason ?? new Error('Managed turn aborted'));
    // A signal already aborted never reached the native runtime, so there is no turn to stop.
    if (host.signal.aborted) this.latch(host.signal.reason ?? new Error('Managed turn aborted'));
    else host.signal.addEventListener('abort', this.#onAbort, { once: true });
  }

  /** Resolves once the turn is decided: a native result or a latched failure. */
  get ended(): Promise<void> {
    return this.#ended.promise;
  }

  get resultIndexMatches(): boolean {
    return this.#resultIndexMatches;
  }

  get terminalCommand(): ITerminalNativeCommand | undefined {
    return this.#terminalCommand;
  }

  acknowledgeTerminalCommand(): void {
    this.#terminalAcknowledged.resolve();
  }

  async waitForTerminalAcknowledgement(): Promise<boolean> {
    const timeout = new AbortController();
    try {
      return await Promise.race([
        this.#terminalAcknowledged.promise.then(() => true),
        this.#latched.promise.then(() => false),
        delay(TERMINAL_ACKNOWLEDGEMENT_MS, false, { signal: timeout.signal, ref: false }),
      ]);
    } finally {
      timeout.abort();
    }
  }

  /** The host signal no longer concerns the connection once the turn is over. */
  release(): void {
    this.#released = true;
    this.#host.signal.removeEventListener('abort', this.#onAbort);
    clearTimeout(this.#graceTimer);
    this.#graceTimer = undefined;
  }

  /** Identities of the tool frames this turn submitted to the host. */
  get frameIds(): readonly string[] {
    return this.#frameIds;
  }

  /** The host actions of the receipts this turn delivered to the native runtime. */
  get actionIds(): readonly string[] {
    const ids: string[] = [];
    for (const call of this.#calls.values())
      if (call.actionId !== undefined) ids.push(call.actionId);
    return ids;
  }

  get failed(): boolean {
    return this.#failure !== undefined;
  }

  get #interrupting(): boolean {
    return this.#interrupt !== undefined;
  }

  /** Record the first failure, stop the native process and release every waiter. */
  latch(error: unknown): void {
    if (this.#failure !== undefined) return;
    this.#failure = { error };
    for (const waiter of this.#admissions.values()) waiter.reject(error);
    this.#ended.resolve();
    this.#latched.resolve();
    this.#connection.abortController.abort(error);
  }

  /**
   * The host aborted the turn. A healthy turn on a verified connection is stopped alone and the
   * process kept; anything else (an earlier failure, a process not yet verified, a turn already
   * decided) keeps the process-killing latch.
   */
  #cancel(reason: unknown): void {
    if (
      this.#failure !== undefined ||
      this.#interrupting ||
      this.#result !== undefined ||
      !this.#connection.inventoryVerified
    )
      return this.latch(reason);
    const normalUntil = performance.now() + this.#connection.interruptGraceMs;
    this.#interrupt = {
      normalUntil,
      stopBy: normalUntil + this.#connection.lateInterruptGraceMs,
      late: false,
    };
    const cancelled = new Error('The turn was cancelled.');
    for (const waiter of this.#admissions.values()) waiter.reject(cancelled);
    this.#scheduleStopCheck();
    // A refusal that arrives after this turn is over concerns no turn: the next one may be running.
    const failed = (error: unknown): void => {
      if (this.#released) return;
      this.#refuse(
        `the native runtime could not interrupt the cancelled turn: ${error instanceof Error ? error.message : String(error)}`,
      );
    };
    try {
      this.#connection.interruptNative().catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  #checkStopDeadline(now: number): void {
    const interrupt = this.#interrupt;
    if (interrupt === undefined || this.#result !== undefined || now < interrupt.normalUntil)
      return;
    if (
      now >= interrupt.stopBy ||
      this.#connection.verifiedNativeSessionId === undefined ||
      this.#sent.expectedResultIndex === undefined ||
      this.#unexpectedRequest ||
      this.#toolActivity ||
      this.#pending.size !== 0
    )
      return this.#refuse('the native runtime did not stop the cancelled turn in time');
    interrupt.late = true;
  }

  #scheduleStopCheck(): void {
    const interrupt = this.#interrupt;
    if (interrupt === undefined || this.#result !== undefined || this.#released) return;
    const now = performance.now();
    this.#checkStopDeadline(now);
    if (this.#failure !== undefined) return;
    const next = interrupt.late ? interrupt.stopBy : interrupt.normalUntil;
    this.#graceTimer = setTimeout(() => this.#scheduleStopCheck(), Math.ceil(next - now));
    this.#graceTimer.unref?.();
  }

  #refuse(reason: string): void {
    this.latch(refusal(this.#provider, reason));
  }

  #sawToolActivity(): void {
    this.#checkStopDeadline(performance.now());
    this.#toolActivity = true;
    if (this.#interrupt?.late === true)
      this.#refuse('the native runtime reported a tool while settling the late cancellation');
    else if (this.#apiErrorResult)
      this.#refuse('the native runtime attempted a tool after its API failure');
  }

  readonly canUseTool: TNativeCanUseTool = async (toolName, input, options) => {
    this.#sawToolActivity();
    const deny = (message: string): TNativePermissionResult => ({
      behavior: 'deny',
      message,
      interrupt: true,
    });
    if (this.#failure !== undefined) return deny('The turn has ended.');
    if (this.#interrupting) return deny('The turn was cancelled.');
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
      return deny(
        this.#interrupting && this.#failure === undefined
          ? 'The turn was cancelled.'
          : 'The turn has ended.',
      );
    }
    if (this.#failure !== undefined) return deny('The turn has ended.');
    if (this.#interrupting) return deny('The turn was cancelled.');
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
    this.#sawToolActivity();
    if (this.#interrupting && this.#failure === undefined)
      return this.#denyHook('The turn was cancelled.');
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
    return this.#denyHook('This tool is not available.');
  };

  #denyHook(reason: string): Record<string, unknown> {
    return {
      continue: false,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    };
  }

  /** A host tool call from the native runtime, answered only with the host's settled receipt. */
  readonly handleToolCall = async (request: IHostToolCall): Promise<IToolServerResult> => {
    this.#sawToolActivity();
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
    // A frame that completed after the cancel was never admitted; it gets no host effect.
    if (call === undefined && this.#interrupting && this.#reported.has(id)) return TURN_CANCELLED;
    if (call === undefined) return refused(`host tool call ${id} was never admitted by the host`);
    if (!call.approved) return refused(`host tool call ${id} bypassed the permission gate`);
    if (call.entry !== entry || !sameObject(call.input, request.arguments))
      return refused(`host tool call ${id} differs from the admitted frame`);
    if (call.handled) return refused(`host tool call ${id} was delivered twice`);
    call.handled = true;
    if (this.#interrupting) return TURN_CANCELLED;
    let receipt: IManagedToolReceipt;
    try {
      receipt = await call.receipt;
    } catch (error) {
      // A receipt that fails because the host cancelled the call is expected; the executable
      // ignores this answer once it stopped the call.
      if (this.#interrupting) return TURN_CANCELLED;
      // Already latched where the receipt failed; latching again keeps the first cause.
      this.latch(error);
      return {
        isError: true,
        content: [{ type: 'text', text: 'The host could not settle this call.' }],
      };
    }
    if (this.#failure !== undefined) return TURN_ENDED;
    // Not delivered: the executable was already told this call was stopped.
    if (this.#interrupting) return TURN_CANCELLED;
    call.delivered = true;
    call.actionId = receipt.actionId;
    return observedResult(receipt.observation);
  };

  /**
   * A liveness report for a host call the executable is waiting on, sent while the host holds the
   * call (for example while the person decides on its approval). The pinned executable names the
   * held call as the parent and gives the report its own derived identity; only that shape is
   * accepted, so progress for any other call, or from a nested agent, is nested agent activity.
   */
  #progress(message: TRecord): void {
    const parent = text(message['parent_tool_use_id']);
    const id = text(message['tool_use_id']);
    const call = parent === undefined ? undefined : this.#calls.get(parent);
    if (
      message['heartbeat'] !== true ||
      call?.approved !== true ||
      id === undefined ||
      !id.startsWith(`${parent}-heartbeat-`) ||
      message['subagent_type'] !== undefined ||
      message['subagent_retry'] !== undefined ||
      message['task_id'] !== undefined
    )
      this.#refuse('the native runtime started nested agent activity');
  }

  #admission(id: string): IDeferred {
    let waiter = this.#admissions.get(id);
    if (waiter === undefined) {
      waiter = deferred();
      if (this.#failure !== undefined) waiter.reject(this.#failure.error);
      else if (this.#calls.has(id)) waiter.resolve();
      else if (this.#interrupting) waiter.reject(new Error('The turn was cancelled.'));
      this.#admissions.set(id, waiter);
    }
    return waiter;
  }

  #observeBookkeeping(message: TRecord): void {
    const sessionId = message['session_id'];
    const verifiedSession = this.#connection.verifiedNativeSessionId;
    const requesting =
      message['type'] === 'system' &&
      message['subtype'] === 'status' &&
      message['status'] === 'requesting';
    const commandStarting =
      message['type'] === 'command_lifecycle' &&
      (message['state'] === 'queued' || message['state'] === 'started');
    const prompts = message['user_message_uuids'];
    const currentRequest =
      requesting &&
      hasFields(message, [
        'type',
        'subtype',
        'status',
        'session_id',
        'uuid',
        'user_message_uuids',
      ]) &&
      isUuid(message['uuid']) &&
      Array.isArray(prompts) &&
      prompts.length === 1 &&
      prompts[0] === this.#sent.uuid;
    if (
      isUuid(sessionId) &&
      (this.#bookkeepingSessionId === undefined || this.#bookkeepingSessionId === sessionId) &&
      (verifiedSession === undefined || verifiedSession === sessionId) &&
      (currentRequest ||
        matchesNativeCommand(message, { sessionId, promptId: this.#sent.uuid }, [
          'queued',
          'started',
        ]))
    ) {
      this.#bookkeepingSessionId = sessionId;
      return;
    }
    this.#unrecognizedActivity = true;
    if (requesting || commandStarting) {
      this.#unexpectedRequest = true;
      if (this.#interrupt?.late === true)
        this.#refuse('the native runtime reported another request while settling the cancellation');
    }
  }

  #interruptionMessageId(message: TRecord): string | undefined {
    const uuid = message['uuid'];
    const sessionId = message['session_id'];
    const promptId = message['user_message_uuid'];
    if (
      this.#interrupting &&
      isUuid(uuid) &&
      uuid !== this.#sent.uuid &&
      isUuid(sessionId) &&
      sessionId === this.#connection.verifiedNativeSessionId &&
      (promptId === undefined || promptId === this.#sent.uuid)
    )
      return uuid;
    return undefined;
  }

  #advanceInterruptionTail(message: TRecord): boolean {
    const event = record(message['event']);
    if (
      message['type'] !== 'stream_event' ||
      message['session_id'] !== this.#connection.verifiedNativeSessionId ||
      !isUuid(message['uuid']) ||
      this.#current === undefined ||
      this.#current.id !== this.#interruptionAssistant?.id ||
      event === undefined
    )
      return false;
    switch (this.#interruptionTail) {
      case 'block':
        if (
          event['type'] !== 'content_block_stop' ||
          event['index'] !== 0 ||
          !hasFields(event, ['type', 'index'])
        )
          return false;
        this.#interruptionTail = 'usage';
        return true;
      case 'usage': {
        const delta = record(event['delta']);
        const usage = record(event['usage']);
        const remoteTools = record(usage?.['server_tool_use']);
        if (
          event['type'] !== 'message_delta' ||
          !hasFields(event, ['type', 'context_management', 'delta', 'usage']) ||
          event['context_management'] !== null ||
          delta === undefined ||
          !hasFields(delta, ['container', 'stop_details', 'stop_reason', 'stop_sequence']) ||
          Object.values(delta).some((value) => value !== null) ||
          remoteTools === undefined ||
          !hasFields(remoteTools, ['web_search_requests', 'web_fetch_requests']) ||
          Object.values(remoteTools).some((value) => value !== 0)
        )
          return false;
        this.#interruptionTail = 'message';
        return true;
      }
      case 'message':
        if (event['type'] !== 'message_stop' || !hasFields(event, ['type'])) return false;
        this.#interruptionTail = 'closed';
        return true;
      case 'closed':
        return false;
    }
  }

  /**
   * Anything the native runtime sends shows it is alive, which keeps the host's idle bound from
   * ending a long reply. The host records the report itself and ends its own turn on a refusal, so
   * nothing waits for the answer; after a cancel the host takes no more events.
   */
  #reportActivity(): void {
    if (this.#interrupting || this.#host.signal.aborted) return;
    void this.#host.emit({ kind: 'activity' }).catch(() => undefined);
  }

  /** Consume one native message. Returns true once the turn is decided: a result or a latched failure. */
  observe(value: unknown): boolean {
    this.#checkStopDeadline(performance.now());
    if (this.#failure !== undefined) return true;
    this.#reportActivity();
    const message = record(value);
    if (message === undefined) {
      this.#refuse('the native runtime sent a message that is not an object');
      return true;
    }
    if (message['type'] === 'tool_progress') {
      this.#sawToolActivity();
      this.#progress(message);
      return this.#failure !== undefined;
    }
    const parent = message['parent_tool_use_id'];
    if (parent !== undefined && parent !== null) {
      this.#refuse('the native runtime started nested agent activity');
      return true;
    }
    if (
      this.#interruptionMarker !== undefined &&
      message['type'] !== 'result' &&
      !this.#advanceInterruptionTail(message)
    )
      this.#unrecognizedActivity = true;
    switch (message['type']) {
      case 'system':
        if (message['subtype'] === 'init') this.#verifyInventory(message);
        else if (message['subtype'] === 'compact_boundary')
          this.#refuse(
            'the native runtime compacted its context, which the host journal cannot follow',
          );
        else this.#observeBookkeeping(message);
        break;
      case 'command_lifecycle':
        this.#observeBookkeeping(message);
        break;
      case 'stream_event':
        this.#streamed = true;
        if (!this.#connection.inventoryVerified)
          this.#refuse('the native runtime streamed before its tool inventory was verified');
        else this.#stream(record(message['event']));
        break;
      case 'assistant': {
        const assistant = record(message['message']);
        const id = text(assistant?.['id']);
        const uuid = text(message['uuid']);
        const nativeSessionId = text(message['session_id']);
        if (id !== undefined && uuid !== undefined && nativeSessionId !== undefined)
          this.#reportedAssistant = { id, uuid, nativeSessionId };
        this.#assistantCount += 1;
        const blocks: unknown = assistant?.['content'];
        const block = Array.isArray(blocks) && blocks.length === 1 ? record(blocks[0]) : undefined;
        const interruptionId = this.#interruptionMessageId(message);
        const partial = nativeSingleText(blocks);
        if (interruptionId !== undefined && id !== undefined && partial !== undefined)
          this.#interruptionAssistant = { id, uuid: interruptionId, content: partial };
        const status = message['api_error_status'];
        const error = message['error'];
        if (
          isUuid(uuid) &&
          uuid !== this.#sent.uuid &&
          isUuid(nativeSessionId) &&
          message['user_message_uuid'] === this.#sent.uuid &&
          (((status === 400 || status === 422) && error === 'unknown') ||
            (status === 403 && error === 'authentication_failed')) &&
          block?.['type'] === 'text' &&
          typeof block['text'] === 'string'
        )
          this.#apiErrorAssistant = { uuid, sessionId: nativeSessionId, status };
        this.#reportAssistant(assistant?.['content']);
        break;
      }
      case 'user': {
        this.#userCount += 1;
        const user = record(message['message']);
        const content = user?.['content'];
        if (this.#interrupting) {
          const interruptionId = this.#interruptionMessageId(message);
          if (
            user?.['role'] === 'user' &&
            interruptionId !== undefined &&
            this.#interruptionAssistant !== undefined &&
            nativeSingleText(content) === NATIVE_INTERRUPTION_MARKER
          ) {
            this.#interruptionMarker = interruptionId;
            this.#interruptionTail = this.#current === undefined ? 'closed' : 'block';
          } else this.#unrecognizedActivity = true;
          this.#reportInterruptedUser(content);
        } else {
          this.#unrecognizedActivity = true;
          this.#reportToolResults(content);
        }
        break;
      }
      case 'result': {
        const promptIds = message['user_message_uuids'];
        const matchesPrompt =
          message['user_message_uuid'] === this.#sent.uuid &&
          (promptIds === undefined ||
            (Array.isArray(promptIds) &&
              promptIds.length === 1 &&
              promptIds[0] === this.#sent.uuid));
        const resultUuid = message['uuid'];
        const uniqueResult = isUuid(resultUuid) && resultUuid !== this.#sent.uuid;
        this.#resultIndexMatches =
          this.#sent.expectedResultIndex !== undefined &&
          message['result_index'] === this.#sent.expectedResultIndex;
        const rejected = this.#apiErrorAssistant;
        this.#apiErrorResult =
          rejected !== undefined &&
          message['subtype'] === 'success' &&
          message['is_error'] === true &&
          message['terminal_reason'] === 'api_error' &&
          message['api_error_status'] === rejected.status &&
          matchesPrompt &&
          uniqueResult &&
          resultUuid !== rejected.uuid;
        this.#result = {
          subtype: text(message['subtype']),
          isError: message['is_error'] === true,
          text: text(message['result']),
          terminalReason: text(message['terminal_reason']),
          nativeSessionId: text(message['session_id']),
          uuid: uniqueResult ? resultUuid : undefined,
        };
        const verifiedSession = this.#connection.verifiedNativeSessionId;
        const completed = this.#result.subtype === 'success' && message['is_error'] === false;
        const stopped =
          this.#interrupting && matchesPrompt && uniqueResult && this.#stoppedByInterrupt();
        if (
          this.#resultIndexMatches &&
          verifiedSession !== undefined &&
          this.#result.nativeSessionId === verifiedSession &&
          message['user_message_uuid'] === this.#sent.uuid &&
          (completed || stopped || this.#provedApiRejection())
        )
          this.#terminalCommand = {
            sessionId: verifiedSession,
            promptId: this.#sent.uuid,
            state: completed ? 'completed' : 'cancelled',
          };
        if (
          this.#interrupt?.late === true &&
          (this.#terminalCommand === undefined ||
            !matchesPrompt ||
            !uniqueResult ||
            (!completed && this.#result.terminalReason !== 'aborted_streaming'))
        ) {
          this.#refuse('the late native stop did not confirm the cancelled turn');
          return true;
        }
        // The native runtime confirmed the stop; what remains is the host settling its own calls.
        if (this.#interrupting) {
          clearTimeout(this.#graceTimer);
          this.#graceTimer = undefined;
        }
        this.#ended.resolve();
        return true;
      }
      default:
        this.#unrecognizedActivity = true;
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
    const sessionId = init['session_id'];
    const earlierSession =
      this.#connection.expectedNativeSessionId ?? this.#connection.verifiedNativeSessionId;
    if (earlierSession !== undefined && sessionId !== earlierSession)
      return this.#refuse('the native runtime opened a different transcript');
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
    if (isUuid(sessionId)) this.#connection.verifiedNativeSessionId = sessionId;
    this.#connection.inventoryVerified = true;
  }

  #stream(event: TRecord | undefined): void {
    const index = typeof event?.['index'] === 'number' ? event['index'] : -1;
    switch (event?.['type']) {
      case 'message_start': {
        this.#streamMessageCount += 1;
        if (this.#current !== undefined)
          return this.#refuse('the native runtime interleaved two model messages');
        if (this.#final !== undefined)
          return this.#refuse('the native runtime continued after its final answer');
        const message = record(event['message']);
        const id = text(message?.['id']);
        if (id === undefined || id.length === 0 || this.#connection.messageIds.has(id))
          return this.#refuse('a native model message has no unique identity');
        this.#connection.messageIds.add(id);
        this.#current = {
          id,
          blocks: new Map(),
          usage: nativeUsage(message?.['usage']),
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
          this.#sawToolActivity();
          if (this.#failure !== undefined) return;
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
        else if (type === 'thinking_delta' && block.kind === 'thinking') {
          // Reasoning streamed after the cancel goes nowhere: the host turn no longer takes events.
          if (!this.#interrupting)
            this.#track(
              this.#host.emit({
                kind: 'thinking-delta',
                frameId: this.#current!.id,
                text: text(delta?.['thinking']) ?? '',
              }),
            );
        } else if (type !== 'signature_delta')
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
        if (current !== undefined) current.usage = nativeUsage(event['usage'], current.usage);
        return;
      }
      case 'message_stop': {
        const current = this.#open();
        if (current === undefined) return;
        this.#current = undefined;
        if (this.#interrupting) this.#cutOff(current);
        else this.#complete(current);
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

  /** A host promise the outcome waits for; `cancellable` ones may fail once the turn is cancelled. */
  #track(promise: Promise<unknown>, cancellable = false): void {
    this.#pending.add(promise);
    void promise.then(
      () => this.#pending.delete(promise),
      (error: unknown) => {
        this.#pending.delete(promise);
        if (!(cancellable && this.#interrupting)) this.latch(error);
      },
    );
  }

  /**
   * A model message whose stream ended after the cancel: nothing of it reaches the host. Its calls
   * were never admitted, so only their identities are kept, to recognise the executable's
   * statement that they were stopped.
   */
  #cutOff(message: IAssembledMessage): void {
    this.#cutMessage = message;
    for (const block of message.blocks.values()) {
      if (block.kind !== 'tool' || block.id === undefined || block.input === undefined) continue;
      if (this.#calls.has(block.id))
        return this.#refuse(`native call identity ${block.id} was used twice`);
      const reported = this.#reported.get(block.id);
      if (
        reported !== undefined &&
        (reported.name !== block.name || !sameObject(block.input, reported.input))
      )
        return this.#refuse(`native call ${block.id} was reported two ways`);
      this.#reported.set(block.id, { name: block.name ?? '', input: block.input });
    }
  }

  #complete(message: IAssembledMessage): void {
    const blocks = [...message.blocks.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, block]) => block);
    const content = blocks
      .filter((block) => block.kind === 'text')
      .map((block) => block.text)
      .join('');
    const { inputTokens = 0, outputTokens = 0, cacheReadTokens, cacheWriteTokens } = message.usage;
    const promptTokens = inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
    const usage = {
      promptTokens,
      completionTokens: outputTokens,
      totalTokens: promptTokens + outputTokens,
      ...(cacheReadTokens !== undefined && { cacheReadTokens }),
      ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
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
    this.#frameIds.push(batch.id);
    const receipts = this.#host.execute(batch);
    this.#track(receipts, true);
    for (const call of calls) {
      const receipt = receipts.then((settled) => {
        const match = settled.find((candidate) => candidate.toolCallId === call.id);
        if (match === undefined) {
          const missing = refusal(this.#provider, `the host returned no receipt for ${call.id}`);
          if (!this.#interrupting) this.latch(missing);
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
      if (block?.['type'] !== 'tool_use') continue;
      this.#sawToolActivity();
      if (this.#failure !== undefined) return;
      const id = text(block['id']);
      if (id === undefined) continue;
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

  /**
   * While the turn is being cancelled the executable reports what it stopped: calls the host did
   * not deliver (an error result each), and the marker of the interruption. Anything else is a
   * violation, as it is outside a cancel.
   */
  #reportInterruptedUser(content: unknown): void {
    const blocks = Array.isArray(content) ? content.map(record) : [];
    const only = blocks.length === 1 ? blocks[0] : undefined;
    if (only?.['type'] === 'text') {
      if (text(only['text'])?.startsWith(INTERRUPT_MARKER) === true) return;
      return this.#refuse('the native runtime sent an unexpected message while stopping the turn');
    }
    if (blocks.length === 0 || blocks.some((block) => block?.['type'] !== 'tool_result'))
      return this.#refuse('the native runtime sent an unexpected message while stopping the turn');
    this.#sawToolActivity();
    if (this.#failure !== undefined) return;
    for (const block of blocks) {
      const id = text(block?.['tool_use_id']);
      const call = id === undefined ? undefined : this.#calls.get(id);
      if (id !== undefined && call?.delivered === true) continue;
      const stopped = block?.['is_error'] === true;
      if (id !== undefined && stopped && (call !== undefined || this.#reported.has(id))) {
        this.#cut.add(id);
        continue;
      }
      return this.#refuse(
        `the native runtime answered call ${String(id)} without the host's result`,
      );
    }
  }

  /** The reply text the cancel cut off: the completed final answer, else the message in progress. */
  #partial(): { id: string; content: string } | undefined {
    if (this.#final !== undefined)
      return this.#final.text.trim().length === 0
        ? undefined
        : { id: this.#final.id, content: this.#final.text };
    const message = this.#current ?? this.#cutMessage;
    if (message === undefined) return undefined;
    const content = [...message.blocks.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, block]) => block)
      .filter((block) => block.kind === 'text')
      .map((block) => block.text)
      .join('');
    return content.trim().length === 0 ? undefined : { id: message.id, content };
  }

  #stoppedByInterrupt(): boolean {
    const result = this.#result;
    return (
      result?.subtype === 'error_during_execution' &&
      result.isError &&
      result.terminalReason !== undefined &&
      STOPPED_REASONS.has(result.terminalReason)
    );
  }

  /** The end of a cancelled turn: the executable stopped it, and the host has settled what it held. */
  async #interruptedOutcome(): Promise<TNativeTurnOutcome> {
    const receipts = [...this.#calls.values()].map((call) => call.receipt);
    await Promise.race([
      Promise.allSettled([...this.#pending, ...receipts]),
      this.#latched.promise,
    ]);
    if (this.#failure !== undefined) throw this.#failure.error;
    const result = this.#result;
    if (result === undefined)
      throw refusal(this.#provider, 'the native runtime ended without a result');
    const finished = result.subtype === 'success' && !result.isError;
    if (!this.#stoppedByInterrupt() && !finished)
      throw refusal(
        this.#provider,
        `the native runtime ended the cancelled turn with ${String(result.subtype)} (${String(result.terminalReason)})`,
      );
    if (finished)
      for (const [id, call] of this.#calls)
        if (!call.delivered || this.#cut.has(id))
          throw refusal(
            this.#provider,
            `the native runtime finished the cancelled turn without delivering the host result for ${id}`,
          );
    const partial = this.#partial();
    return { kind: 'interrupted', ...(partial === undefined ? {} : { partial }) };
  }

  /** The SDK identity of the exact final assistant frame accepted by the host. */
  get restartPosition(): INativeRestartPosition | undefined {
    const reported = this.#reportedAssistant;
    const sessionId = this.#connection.expectedNativeSessionId;
    if (
      reported === undefined ||
      sessionId === undefined ||
      this.#final?.id !== reported.id ||
      this.#result?.nativeSessionId !== sessionId ||
      reported.nativeSessionId !== sessionId
    )
      return undefined;
    return {
      after: 'completed',
      nativeSessionId: sessionId,
      nativeMessageId: reported.uuid,
      hostMessageId: reported.id,
    };
  }

  interruptionRestartPosition(
    prompt: string,
    partial: { id: string; content: string } | undefined,
  ): INativeRestartPosition | undefined {
    const terminal = this.#terminalCommand;
    const assistant = this.#interruptionAssistant;
    const marker = this.#interruptionMarker;
    const streamed = this.#current ?? this.#cutMessage;
    if (
      terminal?.state !== 'cancelled' ||
      this.#result?.terminalReason !== 'aborted_streaming' ||
      this.#failure !== undefined ||
      this.#toolActivity ||
      this.#reported.size !== 0 ||
      this.#admissions.size !== 0 ||
      this.#calls.size !== 0 ||
      this.#pending.size !== 0 ||
      this.#unrecognizedActivity ||
      this.#interruptionTail !== 'closed' ||
      this.#assistantCount !== 1 ||
      this.#userCount !== 1 ||
      this.#streamMessageCount !== 1 ||
      this.#final !== undefined ||
      assistant === undefined ||
      marker === undefined ||
      marker === assistant.uuid ||
      this.#result.uuid === assistant.uuid ||
      this.#result.uuid === marker ||
      (this.#bookkeepingSessionId !== undefined &&
        this.#bookkeepingSessionId !== terminal.sessionId) ||
      streamed?.blocks.size !== 1 ||
      streamed.blocks.get(0)?.kind !== 'text' ||
      partial?.id !== streamed.id ||
      partial.id !== assistant.id ||
      partial.content !== assistant.content
    )
      return undefined;
    return {
      after: 'interrupted',
      nativeSessionId: terminal.sessionId,
      nativeMessageId: marker,
      hostMessageId: assistant.id,
      interruption: {
        nativePromptId: terminal.promptId,
        nativeAssistantId: assistant.uuid,
        hostMessageId: assistant.id,
        promptDigest: sha256Hex(prompt),
        replyDigest: sha256Hex(partial.content),
      },
    };
  }

  #provedApiRejection(): INativeApiRejection | undefined {
    const assistant = this.#apiErrorAssistant;
    if (
      this.#interrupting ||
      !this.#apiErrorResult ||
      !this.#resultIndexMatches ||
      !this.#connection.inventoryVerified ||
      assistant === undefined ||
      assistant.sessionId !== this.#connection.verifiedNativeSessionId ||
      assistant.sessionId !== this.#result?.nativeSessionId ||
      (this.#bookkeepingSessionId !== undefined &&
        this.#bookkeepingSessionId !== assistant.sessionId) ||
      this.#assistantCount !== 1 ||
      this.#streamed ||
      this.#toolActivity ||
      this.#unrecognizedActivity ||
      this.#reported.size !== 0 ||
      this.#admissions.size !== 0 ||
      this.#calls.size !== 0 ||
      this.#pending.size !== 0
    )
      return undefined;
    return {
      kind: 'api-rejected',
      position: {
        after: 'rejected',
        nativeSessionId: assistant.sessionId,
        nativeMessageId: assistant.uuid,
        hostMessageId: assistant.uuid,
      },
      status: assistant.status,
    };
  }

  /** The turn's outcome once the native result arrived or the stream ended. */
  async outcome(): Promise<TNativeTurnOutcome> {
    if (this.#interrupting && this.#failure === undefined) return this.#interruptedOutcome();
    await Promise.allSettled(this.#pending);
    if (this.#failure !== undefined) throw this.#failure.error;
    const result = this.#result;
    if (result === undefined)
      throw refusal(this.#provider, 'the native runtime ended without a result');
    const rejection = this.#provedApiRejection();
    if (rejection !== undefined) return rejection;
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
    return { kind: 'completed', reply: { id: final.id, content: final.text } };
  }
}
