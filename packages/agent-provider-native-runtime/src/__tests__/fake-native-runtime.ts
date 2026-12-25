// The tool-server library is a test-only dependency here; at run time the provider takes it from
// the install root, so the unit tests exercise the same library through the same slice.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { once } from 'node:events';
import { lstatSync } from 'node:fs';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import type {
  IManagedToolReceipt,
  IManagedTurnHost,
  IManagedTurnInput,
  IToolCall,
  TManagedToolBatch,
  TManagedTurnEvent,
} from '@robota-sdk/agent-core';

import { PINNED_NATIVE_RUNTIME, type IVerifiedExecutable } from '../native-executable.js';
import { createNativeLauncher, type INativeLaunch } from '../native-process.js';
import type { INativeRuntimeDependencies } from '../native-runtime-provider.js';
import {
  NATIVE_CALL_ID_META_KEY,
  type INativeQuery,
  type INativeQueryOptions,
  type INativeUserMessage,
  type IToolServerInstance,
  type IToolServerModule,
  type TNativePermissionResult,
} from '../native-sdk.js';

type Options = INativeQueryOptions;
type PermissionResult = TNativePermissionResult;
type SDKMessage = unknown;

const TOOL_SERVER_LIBRARY = {
  McpServer,
  CallToolRequestSchema,
  ListToolsRequestSchema,
} as unknown as IToolServerModule;

/** One model tool call the fake native runtime streams, and how it then behaves for that call. */
export interface IFakeCall {
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
  /** `skip`: never ask for permission, as an auto-approved call would. */
  readonly permission?: 'ask' | 'skip';
  /** Arguments the permission request reports instead of the streamed ones. */
  readonly permissionInput?: Record<string, unknown>;
  /** `absent`: the host tool call carries no native call identity. */
  readonly meta?: 'present' | 'absent';
  /** `false`: the native runtime never calls the host for this call. */
  readonly handle?: boolean;
  /** Messages the native runtime sends while this call's host answer is still pending. */
  readonly whileHeld?: readonly Record<string, unknown>[];
  /**
   * While the host answer is pending, the turn's `stop.reached` runs, and the process then waits
   * for the host answer or the interrupt, whichever comes first.
   */
  readonly holdForInterrupt?: boolean;
}

/** How a turn ends when the host cancels it: what the fake process does until and after interrupt(). */
export interface IFakeStop {
  /** Raw messages sent after the turn's frames, instead of its final reply; then the process waits. */
  readonly stall?: readonly unknown[];
  /** Runs once the process waits for the interrupt (after `stall`, or while a held call waits). */
  readonly reached?: () => void;
  /** Messages sent once interrupt() was called; none leaves the turn silent. */
  readonly onInterrupt: readonly unknown[] | ((turn: IFakeTurnIdentity) => readonly unknown[]);
  /** Make interrupt() reject instead of stopping the turn. */
  readonly interruptRejects?: boolean;
}

interface IFakeTurnIdentity {
  readonly promptId: string | undefined;
  readonly sessionId: string;
  readonly resultIndex: number;
}

/** What the fake native runtime does for one user message. */
export interface IFakeTurn {
  readonly frames: readonly (readonly IFakeCall[])[];
  readonly final: string;
  readonly terminalFailure?: (input: IFakeTurnIdentity) => readonly unknown[];
  readonly finalUsage?: {
    readonly start: Record<string, number>;
    readonly delta: Record<string, number>;
  };
  /** Present: the turn is cancelled by the host and ends as the executable ends an interrupted turn. */
  readonly stop?: IFakeStop;
  /** Present: the final answer is also reported as the assistant row the private transcript holds. */
  readonly reportAssistant?: { readonly uuid: string };
  /** Stream the final answer in `count` deltas, each sent once `release` settled. */
  readonly finalChunks?: { readonly count: number; readonly release: () => Promise<void> | void };
}

export interface IFakeScript extends IFakeTurn {
  readonly tools?: readonly string[];
  readonly apiKeySource?: string;
  /**
   * What the same process does for each further user message. The process stays alive after its
   * last scripted turn, as the executable does, and ends its stream if asked for more.
   */
  readonly later?: readonly IFakeTurn[];
  /** Send another `system/init` with each further user message. */
  readonly initEachTurn?: boolean;
  /** A message to send, or a call to make, after a turn's result while the process is idle. */
  readonly betweenTurns?: (
    turn: number,
    options: Options,
    notice: { readonly promptId: string | undefined; readonly sessionId: string },
  ) => Promise<unknown> | unknown;
  /** Called after the frame's last block streamed, before the message ends. */
  readonly beforeMessageStop?: (frame: number) => Promise<void> | void;
  /**
   * Start `executable` with `args` through the provider's real launcher when the query is created,
   * and close it the way the pinned SDK does: input ended at once, a signal only after its grace.
   * The scripted messages start once the program wrote something, as only a running one speaks.
   */
  readonly launch?: { readonly executable: IVerifiedExecutable; readonly args: readonly string[] };
}

export interface IFakeRun {
  readonly dependencies: Partial<INativeRuntimeDependencies>;
  readonly launches: INativeLaunch[];
  /** The launched native processes, each with the signal that ended it. */
  readonly processes: { readonly exited: Promise<NodeJS.Signals | null> }[];
  readonly queries: Options[];
  /** The user messages the process received, in order. */
  readonly userMessages: string[];
  readonly permissions: { id: string; decision: Promise<PermissionResult> }[];
  readonly toolResults: { id: string; isError: boolean; text: string }[];
  /** Every content block the process received for each delivered call, in order. */
  readonly toolContents: { id: string; content: readonly unknown[] }[];
  /**
   * For each scripted turn of a conversation: resolves once the process waits for its next user
   * message, when the provider has taken everything the process sent. Rejects when the stream ends
   * before that.
   */
  readonly idle: readonly Promise<void>[];
  /** Resolves once the stream of a conversation is over: the process receives nothing more. */
  readonly ended: Promise<void>;
}

const message = (value: unknown): SDKMessage => value as SDKMessage;
/** One turn of the event loop: whatever waits on nothing but promises has happened after it. */
export const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** The pinned SDK's wait between ending its process input and signalling the process. */
const SDK_CLOSE_GRACE_MS = 2000;

export const FAKE_EXECUTABLE: IVerifiedExecutable = {
  path: '/fake/native',
  sha256: 'fake',
  version: PINNED_NATIVE_RUNTIME.executableVersion,
  platform: 'fake',
  identity: { dev: 0, ino: 0, size: 0, mtimeMs: 0 },
};

/** A real program standing in for the native executable, accepted as it is now. */
export function standInExecutable(path: string): IVerifiedExecutable {
  const stat = lstatSync(path);
  return {
    ...FAKE_EXECUTABLE,
    path,
    identity: { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs },
  };
}

/**
 * A stand-in for the native SDK and executable: it streams the scripted model frames, asks the
 * provider's permission callback and calls the provider's in-process tool server the way the
 * pinned executable does, then reports success, whatever the provider latched.
 */
export function fakeNativeRuntime(script: IFakeScript): IFakeRun {
  const launches: INativeLaunch[] = [];
  const processes: IFakeRun['processes'] = [];
  const queries: Options[] = [];
  const userMessages: string[] = [];
  const permissions: IFakeRun['permissions'] = [];
  const toolResults: IFakeRun['toolResults'] = [];
  const toolContents: IFakeRun['toolContents'] = [];
  const interruptions = { calls: 0, waiters: [] as (() => void)[] };
  const idle = [script, ...(script.later ?? [])].map(() => Promise.withResolvers<void>());
  const ended = Promise.withResolvers<void>();
  // A turn no test waits for must not surface as an unhandled rejection.
  for (const { promise } of idle) promise.catch(() => undefined);
  let currentStop: IFakeStop | undefined;
  const interruptedSince = (since: number): Promise<void> =>
    interruptions.calls > since
      ? Promise.resolve()
      : new Promise((resolve) => interruptions.waiters.push(resolve));
  const createQuery = (params: {
    prompt: AsyncIterable<INativeUserMessage>;
    options: Options;
  }): INativeQuery => {
    const { options } = params;
    queries.push(options);
    let close = (): void => undefined;
    let speaks: Promise<unknown> | undefined;
    if (script.launch !== undefined) {
      const forwarded = new AbortController();
      const child = options.spawnClaudeCodeProcess({
        command: options.pathToClaudeCodeExecutable,
        args: [...script.launch.args],
        cwd: options.cwd,
        env: options.env,
        signal: forwarded.signal,
      });
      processes.push({
        exited: new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal))),
      });
      speaks = once(child.stdout, 'readable');
      let closed = false;
      close = () => {
        if (closed) return;
        closed = true;
        child.stdin.end();
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode == null) child.kill('SIGTERM');
          forwarded.abort();
        }, SDK_CLOSE_GRACE_MS).unref();
      };
      options.abortController.signal.addEventListener('abort', close, { once: true });
    }
    async function* stream(): AsyncGenerator<SDKMessage> {
      const prompt = params.prompt[Symbol.asyncIterator]();
      const receive = async (): Promise<INativeUserMessage | undefined> => {
        const next = await prompt.next();
        if (next.done) return undefined;
        userMessages.push(next.value.message.content);
        return next.value;
      };
      let input = await receive();
      if (input === undefined) return;
      await speaks;
      const sessionId =
        ('resume' in options ? options.resume : undefined) ??
        ('sessionId' in options ? options.sessionId : undefined) ??
        '00000000-0000-4000-8000-000000000001';
      const config = options.mcpServers?.['host'] as
        { instance: IToolServerInstance; tools?: unknown } | undefined;
      const client = new Client({ name: 'fake-native', version: '0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await config!.instance.connect(serverTransport);
      await client.connect(clientTransport);
      const listed = await client.listTools();
      const init = (): SDKMessage =>
        message({
          type: 'system',
          subtype: 'init',
          session_id: sessionId,
          tools: script.tools ?? listed.tools.map((tool) => `mcp__host__${tool.name}`),
          mcp_servers: [{ name: 'host', status: 'connected', source: 'sdk' }],
          plugins: [],
          permissionMode: 'default',
          apiKeySource: script.apiKeySource ?? 'ANTHROPIC_API_KEY',
          claude_code_version: PINNED_NATIVE_RUNTIME.executableVersion,
        });
      yield init();
      let messageNumber = 0;
      const turns: IFakeTurn[] = [script, ...(script.later ?? [])];
      for (const [turnIndex, turn] of turns.entries()) {
        if (turnIndex > 0 && script.initEachTurn === true) yield init();
        const identity = { promptId: input.uuid, sessionId, resultIndex: turnIndex };
        const onInterrupt = turn.stop?.onInterrupt;
        const interruptedMessages =
          typeof onInterrupt === 'function' ? onInterrupt(identity) : (onInterrupt ?? []);
        const since = interruptions.calls;
        currentStop = turn.stop;
        let cut = false;
        frames: for (const [frameIndex, frame] of turn.frames.entries()) {
          messageNumber += 1;
          yield message({
            type: 'stream_event',
            parent_tool_use_id: null,
            event: {
              type: 'message_start',
              message: { id: `msg_${messageNumber}`, usage: { input_tokens: 3, output_tokens: 1 } },
            },
          });
          const asked: Promise<PermissionResult>[] = [];
          for (const [index, call] of frame.entries()) {
            yield message({
              type: 'stream_event',
              parent_tool_use_id: null,
              event: {
                type: 'content_block_start',
                index,
                content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} },
              },
            });
            yield message({
              type: 'stream_event',
              parent_tool_use_id: null,
              event: {
                type: 'content_block_delta',
                index,
                delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) },
              },
            });
            yield message({
              type: 'stream_event',
              parent_tool_use_id: null,
              event: { type: 'content_block_stop', index },
            });
            if (call.permission !== 'skip') {
              // Asked as soon as the block ends, as the executable does for a streamed call.
              const decision = options.canUseTool(call.name, call.permissionInput ?? call.input, {
                signal: new AbortController().signal,
                toolUseID: call.id,
                mcpServer: { name: 'host', source: 'sdk' },
              });
              permissions.push({ id: call.id, decision });
              asked.push(decision);
            }
            await pause();
          }
          await script.beforeMessageStop?.(frameIndex);
          yield message({
            type: 'stream_event',
            parent_tool_use_id: null,
            event: {
              type: 'message_delta',
              delta: { stop_reason: 'tool_use' },
              usage: { output_tokens: 4 },
            },
          });
          yield message({
            type: 'stream_event',
            parent_tool_use_id: null,
            event: { type: 'message_stop' },
          });
          await Promise.all(asked);
          const delivered: { type: 'tool_result'; tool_use_id: string }[] = [];
          for (const call of frame) {
            if (call.handle === false) continue;
            const server = call.name.replace(/^mcp__host__/u, '');
            const pending = client.callTool({
              name: server,
              arguments: call.input,
              ...(call.meta === 'absent' ? {} : { _meta: { [NATIVE_CALL_ID_META_KEY]: call.id } }),
            });
            for (const held of call.whileHeld ?? []) {
              await pause();
              yield message(held);
            }
            if (call.holdForInterrupt === true) {
              // The call reaches the provider through promises alone.
              await pause();
              turn.stop?.reached?.();
              // The late host answer is ignored once the process stopped the call.
              pending.catch(() => undefined);
              const winner = await Promise.race([
                pending.then(() => 'answered' as const),
                interruptedSince(since).then(() => 'interrupted' as const),
              ]);
              if (winner === 'interrupted') {
                for (const stopped of interruptedMessages) yield message(stopped);
                cut = true;
                break frames;
              }
            }
            const result = (await pending) as {
              isError?: boolean;
              content: { type: string; text?: string }[];
            };
            toolResults.push({
              id: call.id,
              isError: result.isError === true,
              text: result.content[0]?.text ?? '',
            });
            toolContents.push({ id: call.id, content: result.content });
            delivered.push({ type: 'tool_result', tool_use_id: call.id });
          }
          yield message({
            type: 'user',
            parent_tool_use_id: null,
            message: { role: 'user', content: delivered },
          });
        }
        if (!cut && turn.stop?.stall !== undefined) {
          for (const event of turn.stop.stall) yield message(event);
          turn.stop.reached?.();
          await interruptedSince(since);
          for (const stopped of interruptedMessages) yield message(stopped);
          cut = true;
        }
        if (cut) {
          // The process stays alive and idle until the next user message.
          await pause();
          idle[turnIndex]!.resolve();
          input = await receive();
          if (input === undefined) break;
          continue;
        }
        if (turn.terminalFailure) {
          for (const frame of turn.terminalFailure(identity)) yield message(frame);
        } else {
          messageNumber += 1;
          const finalEvents = [
            {
              type: 'message_start',
              message: {
                id: `msg_${messageNumber}`,
                usage: turn.finalUsage?.start ?? { input_tokens: 5, output_tokens: 1 },
              },
            },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            ...Array.from({ length: turn.finalChunks?.count ?? 1 }, (_, chunk) => ({
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: chunk === 0 ? turn.final : '' },
            })),
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn' },
              usage: turn.finalUsage?.delta ?? { output_tokens: 6 },
            },
            { type: 'message_stop' },
          ];
          for (const event of finalEvents) {
            if (event.type === 'content_block_delta') await turn.finalChunks?.release();
            yield message({ type: 'stream_event', parent_tool_use_id: null, event });
          }
          if (turn.reportAssistant !== undefined)
            yield message({
              type: 'assistant',
              parent_tool_use_id: null,
              uuid: turn.reportAssistant.uuid,
              session_id: sessionId,
              message: {
                id: `msg_${messageNumber}`,
                content: [{ type: 'text', text: turn.final }],
              },
            });
          // The executable reports success here whatever happened to the host.
          yield message({
            type: 'result',
            subtype: 'success',
            is_error: false,
            result: turn.final,
            result_index: turnIndex,
            user_message_uuid: input.uuid,
            session_id: sessionId,
          });
        }
        // The process is idle now; whatever it does here is outside any turn.
        await pause();
        const stray = await script.betweenTurns?.(turnIndex, options, {
          promptId: input.uuid,
          sessionId,
        });
        if (stray !== undefined) yield message(stray);
        idle[turnIndex]!.resolve();
        input = await receive();
        if (input === undefined) break;
      }
      await client.close();
    }
    async function* watchedStream(): AsyncGenerator<SDKMessage> {
      try {
        yield* stream();
      } finally {
        for (const turn of idle)
          turn.reject(new Error('The stream ended before this turn was over'));
        ended.resolve();
      }
    }
    const iterator = watchedStream();
    return {
      [Symbol.asyncIterator]: () => iterator,
      interrupt: async () => {
        if (currentStop?.interruptRejects === true) throw new Error('interrupt refused');
        interruptions.calls += 1;
        for (const wake of interruptions.waiters.splice(0)) wake();
        return { still_queued: [] };
      },
      close: () => close(),
    };
  };
  return {
    dependencies: {
      loadRuntime: async () => ({
        root: '/fake/root',
        executable: script.launch?.executable ?? FAKE_EXECUTABLE,
        query: createQuery,
        toolServer: TOOL_SERVER_LIBRARY,
      }),
      createLauncher: (launch) => {
        launches.push(launch);
        if (script.launch !== undefined) return createNativeLauncher(launch);
        return () => {
          throw new Error('The fake runtime launches a process only when its script asks to');
        };
      },
    },
    launches,
    processes,
    queries,
    userMessages,
    permissions,
    toolResults,
    toolContents,
    idle: idle.map(({ promise }) => promise),
    ended: ended.promise,
  };
}

export interface IFakeHost {
  readonly host: IManagedTurnHost;
  readonly batches: TManagedToolBatch[];
  readonly events: TManagedTurnEvent[];
  /** The events the host turned away because its turn was aborted. */
  readonly refused: TManagedTurnEvent[];
  /** The frames whose host execution has settled, in order. */
  readonly settled: string[];
  /** Abort the managed turn, as a host cancel does. */
  abort(): void;
}

/** A host that records every frame and settles each call, or fails every frame when `fail` is set. */
export function fakeHost(
  options: {
    fail?: Error;
    omitReceiptFor?: string;
    /** What the host committed for a call; by default the plain text of its arguments. */
    observation?: (call: IToolCall) => IManagedToolReceipt['observation'];
    /**
     * Hold every frame until `until` resolves, then settle it: the way a cancelled host call ends
     * (`reject`) or completes anyway (`resolve`).
     */
    hold?: { until: Promise<void>; settle: 'reject' | 'resolve' };
  } = {},
): IFakeHost {
  const batches: TManagedToolBatch[] = [];
  const events: TManagedTurnEvent[] = [];
  const refused: TManagedTurnEvent[] = [];
  const controller = new AbortController();
  const settled: string[] = [];
  return {
    batches,
    events,
    refused,
    settled,
    abort: () => controller.abort(new Error('the host aborted the turn')),
    host: {
      signal: controller.signal,
      // Like the real host, a turn that was aborted takes no more events.
      emit: async (event) => {
        if (controller.signal.aborted) {
          refused.push(event);
          throw new Error('the managed turn no longer takes events');
        }
        events.push(event);
      },
      execute: async (batch): Promise<readonly IManagedToolReceipt[]> => {
        batches.push(structuredClone(batch));
        if (options.fail) throw options.fail;
        if (options.hold !== undefined) {
          await options.hold.until;
          settled.push(batch.id);
          if (options.hold.settle === 'reject') throw new Error('the host cancelled the call');
        }
        return batch.toolCalls
          .filter((call) => call.id !== options.omitReceiptFor)
          .map((call) => ({
            toolCallId: call.id,
            actionId: `action_${call.id}`,
            observation: options.observation?.(call) ?? {
              content: `done:${call.function.arguments}`,
              isError: false,
            },
          }));
      },
    },
  };
}

export const ACT_TOOL = {
  name: 'act',
  description: 'Record an action',
  parameters: { type: 'object' as const, properties: { value: { type: 'number' as const } } },
};

/** The input of a conversation's first turn: the system text, nothing committed, the prompt. */
export function turnInput(overrides: Partial<IManagedTurnInput> = {}): IManagedTurnInput {
  return {
    history: [
      { id: 's', role: 'system', content: 'Host prompt', timestamp: new Date(), state: 'complete' },
    ],
    prompt: 'Do it',
    tools: [ACT_TOOL],
    model: 'fake-model',
    binding: {
      version: 1,
      sessionId: 'session',
      connectionId: 'connection',
      revision: 0,
      actionFrontier: [],
      frameIds: [],
    },
    ...overrides,
  };
}

/** A turn the model service refuses with a client error before the executable streams or runs a tool. */
export function rejectedTurn(
  options: {
    status?: 400 | 403 | 422;
    assistant?: Record<string, unknown>;
    result?: Record<string, unknown>;
    frames?: IFakeScript['frames'];
    beforeFailure?: Record<string, unknown>;
  } = {},
): IFakeScript {
  const failureId = REJECTION_MESSAGE_ID;
  return {
    frames: options.frames ?? [],
    final: '',
    terminalFailure: ({ sessionId, resultIndex, promptId }) => [
      ...['queued', 'started'].map((state) => ({
        type: 'command_lifecycle',
        state,
        uuid: '00000000-0000-4000-8000-000000000004',
        command_uuid: promptId,
        session_id: sessionId,
      })),
      {
        type: 'system',
        subtype: 'status',
        status: 'requesting',
        uuid: '00000000-0000-4000-8000-000000000005',
        user_message_uuids: [promptId],
        session_id: sessionId,
        ...options.beforeFailure,
      },
      {
        type: 'assistant',
        session_id: sessionId,
        uuid: failureId,
        user_message_uuid: promptId,
        api_error_status: options.status ?? 400,
        error: options.status === 403 ? 'authentication_failed' : 'unknown',
        message: {
          id: 'synthetic',
          content: [{ type: 'text', text: 'Backend detail excluded from the host error' }],
        },
        ...options.assistant,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: true,
        session_id: sessionId,
        uuid: '00000000-0000-4000-8000-000000000003',
        user_message_uuid: promptId,
        result_index: resultIndex,
        terminal_reason: 'api_error',
        api_error_status: options.status ?? 400,
        ...options.result,
      },
    ],
  };
}

/** The identity of the native row that holds a rejected turn's error. */
export const REJECTION_MESSAGE_ID = '00000000-0000-4000-8000-000000000002';
