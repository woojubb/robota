// The tool-server library is a test-only dependency here; at run time the provider takes it from
// the install root, so the unit tests exercise the same library through the same slice.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { lstatSync } from 'node:fs';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import type {
  IManagedToolReceipt,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedToolBatch,
  TManagedTurnEvent,
} from '@robota-sdk/agent-core';

import { NATIVE_CALL_ID_META_KEY } from '../host-tool-server.js';
import { PINNED_NATIVE_RUNTIME, type IVerifiedExecutable } from '../native-executable.js';
import { createNativeLauncher, type INativeLaunch } from '../native-process.js';
import type { INativeRuntimeDependencies } from '../native-runtime-provider.js';
import type {
  INativeQuery,
  INativeQueryOptions,
  INativeUserMessage,
  IToolServerInstance,
  IToolServerModule,
  TNativePermissionResult,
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
}

export interface IFakeScript {
  readonly tools?: readonly string[];
  readonly frames: readonly (readonly IFakeCall[])[];
  readonly final: string;
  /** Called after the frame's last block streamed, before the message ends. */
  readonly beforeMessageStop?: (frame: number) => Promise<void> | void;
  /**
   * Start `executable` with `args` through the provider's real launcher when the query is created,
   * and close it the way the pinned SDK does: input ended at once, a signal only after its grace.
   */
  readonly launch?: { readonly executable: IVerifiedExecutable; readonly args: readonly string[] };
}

/** How a launched native process ended, and when. */
export interface IFakeExit {
  readonly signal: NodeJS.Signals | null;
  readonly at: number;
}

export interface IFakeRun {
  readonly dependencies: Partial<INativeRuntimeDependencies>;
  readonly launches: INativeLaunch[];
  readonly processes: { readonly exited: Promise<IFakeExit> }[];
  readonly queries: Options[];
  readonly permissions: { id: string; decision: Promise<PermissionResult> }[];
  readonly toolResults: { id: string; isError: boolean; text: string }[];
}

const message = (value: unknown): SDKMessage => value as SDKMessage;
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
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
  const permissions: IFakeRun['permissions'] = [];
  const toolResults: IFakeRun['toolResults'] = [];
  const createQuery = (params: {
    prompt: AsyncIterable<INativeUserMessage>;
    options: Options;
  }): INativeQuery => {
    const { options } = params;
    queries.push(options);
    let close = (): void => undefined;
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
        exited: new Promise((resolve) =>
          child.once('exit', (_code, signal) => resolve({ signal, at: Date.now() })),
        ),
      });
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
      await prompt.next();
      const config = options.mcpServers?.['host'] as
        { instance: IToolServerInstance; tools?: unknown } | undefined;
      const client = new Client({ name: 'fake-native', version: '0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await config!.instance.connect(serverTransport);
      await client.connect(clientTransport);
      const listed = await client.listTools();
      yield message({
        type: 'system',
        subtype: 'init',
        tools: script.tools ?? listed.tools.map((tool) => `mcp__host__${tool.name}`),
        mcp_servers: [{ name: 'host', status: 'connected', source: 'sdk' }],
        plugins: [],
        permissionMode: 'default',
        apiKeySource: 'none',
        claude_code_version: PINNED_NATIVE_RUNTIME.executableVersion,
      });
      let messageNumber = 0;
      for (const [frameIndex, frame] of script.frames.entries()) {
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
          const result = (await client.callTool({
            name: server,
            arguments: call.input,
            ...(call.meta === 'absent' ? {} : { _meta: { [NATIVE_CALL_ID_META_KEY]: call.id } }),
          })) as { isError?: boolean; content: { type: string; text?: string }[] };
          toolResults.push({
            id: call.id,
            isError: result.isError === true,
            text: result.content[0]?.text ?? '',
          });
          delivered.push({ type: 'tool_result', tool_use_id: call.id });
        }
        yield message({
          type: 'user',
          parent_tool_use_id: null,
          message: { role: 'user', content: delivered },
        });
      }
      messageNumber += 1;
      const finalEvents = [
        {
          type: 'message_start',
          message: { id: `msg_${messageNumber}`, usage: { input_tokens: 5, output_tokens: 1 } },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: script.final },
        },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } },
        { type: 'message_stop' },
      ];
      for (const event of finalEvents)
        yield message({ type: 'stream_event', parent_tool_use_id: null, event });
      // The executable reports success here whatever happened to the host.
      yield message({ type: 'result', subtype: 'success', is_error: false, result: script.final });
      await client.close();
    }
    const iterator = stream();
    return { [Symbol.asyncIterator]: () => iterator, close: () => close() };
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
    permissions,
    toolResults,
  };
}

export interface IFakeHost {
  readonly host: IManagedTurnHost;
  readonly batches: TManagedToolBatch[];
  readonly events: TManagedTurnEvent[];
  /** Abort the managed turn, as a host cancel does. */
  abort(): void;
}

/** A host that records every frame and settles each call, or fails every frame when `fail` is set. */
export function fakeHost(options: { fail?: Error; omitReceiptFor?: string } = {}): IFakeHost {
  const batches: TManagedToolBatch[] = [];
  const events: TManagedTurnEvent[] = [];
  const controller = new AbortController();
  return {
    batches,
    events,
    abort: () => controller.abort(new Error('the host aborted the turn')),
    host: {
      signal: controller.signal,
      emit: async (event) => {
        events.push(event);
      },
      execute: async (batch): Promise<readonly IManagedToolReceipt[]> => {
        batches.push(structuredClone(batch));
        if (options.fail) throw options.fail;
        return batch.toolCalls
          .filter((call) => call.id !== options.omitReceiptFor)
          .map((call) => ({
            toolCallId: call.id,
            actionId: `action_${call.id}`,
            result: { success: true, result: `done:${call.function.arguments}` },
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

export function turnInput(overrides: Partial<IManagedTurnInput> = {}): IManagedTurnInput {
  return {
    messages: [
      { id: 's', role: 'system', content: 'Host prompt', timestamp: new Date(), state: 'complete' },
      { id: 'u', role: 'user', content: 'Do it', timestamp: new Date(), state: 'complete' },
    ],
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
    options: {},
    ...overrides,
  };
}
