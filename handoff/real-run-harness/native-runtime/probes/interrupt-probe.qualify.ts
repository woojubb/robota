// TEMPORARY PROBE (not for commit): observes how the pinned executable behaves on interrupt().
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it } from 'vitest';

import { createHostToolServer, type IHostToolCall } from '../host-tool-server.js';
import type { INativeUserMessage, IToolServerResult } from '../native-sdk.js';
import { createNativeLauncher, nativeEnvironment } from '../native-process.js';
import { loadNativeRuntime } from '../native-root.js';
import { createToolNameMapping, HOST_TOOL_SERVER_NAME } from '../tool-name-mapping.js';

const ROOT = process.env['NATIVE_RUNTIME_ROOT']!;
const OUT = process.env['PROBE_OUT']!;
const CREDENTIAL = [['sk', 'ant', 'oat01'].join('-'), randomBytes(24).toString('hex')].join('-');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type TBlock =
  | { type: 'text'; chunks: string[]; delayMs: number }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; slowMs?: number };
type TReply = { startDelayMs?: number; blocks: TBlock[] };

async function stream(response: ServerResponse, id: string, reply: TReply): Promise<void> {
  if (reply.startDelayMs) await pause(reply.startDelayMs);
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (event: string, data: unknown) =>
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('message_start', {
    type: 'message_start',
    message: {
      id, type: 'message', role: 'assistant', model: 'simulated-model', content: [],
      stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  });
  let index = 0;
  for (const block of reply.blocks) {
    if (response.destroyed) return;
    if (block.type === 'text') {
      send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const chunk of block.chunks) {
        if (response.destroyed) return;
        send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: chunk } });
        await pause(block.delayMs);
      }
    } else {
      send('content_block_start', {
        type: 'content_block_start', index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      const json = JSON.stringify(block.input);
      const parts = block.slowMs ? json.match(/.{1,6}/g) ?? [json] : [json];
      for (const part of parts) {
        if (response.destroyed) return;
        send('content_block_delta', {
          type: 'content_block_delta', index,
          delta: { type: 'input_json_delta', partial_json: part },
        });
        if (block.slowMs) await pause(block.slowMs);
      }
    }
    send('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }
  const usesTools = reply.blocks.some((block) => block.type === 'tool_use');
  send('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: usesTools ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 20 },
  });
  send('message_stop', { type: 'message_stop' });
  response.end();
}

interface IScenario {
  name: string;
  replies: TReply[];
  /** Decide when to interrupt; returns once interrupt() was called. */
  drive: (ctx: {
    interrupt: () => Promise<void>;
    events: { kind: string; at: number; data?: unknown }[];
    waitFor: (predicate: () => boolean) => Promise<void>;
  }) => Promise<void>;
  handler: (call: IHostToolCall, log: (kind: string, data?: unknown) => void) => Promise<IToolServerResult>;
}

async function run(scenario: IScenario): Promise<unknown> {
  const t0 = Date.now();
  const events: { kind: string; at: number; data?: unknown }[] = [];
  const log = (kind: string, data?: unknown) => events.push({ kind, at: Date.now() - t0, data });
  const modelRequests: unknown[] = [];
  let counter = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body: { tools?: unknown[]; messages?: unknown[]; stream?: boolean } = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
        if (request.method !== 'POST' || !(request.url ?? '').startsWith('/v1/messages')) {
          response.writeHead(404, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'x' } }));
          return;
        }
        counter += 1;
        const id = `msg_probe_${counter}`;
        if ((body.tools?.length ?? 0) === 0) {
          await stream(response, id, { blocks: [{ type: 'text', chunks: ['aux'], delayMs: 0 }] });
          return;
        }
        const index = modelRequests.length;
        modelRequests.push({ index, messages: body.messages });
        log('model-request', { index });
        const reply = scenario.replies[index] ?? { blocks: [{ type: 'text', chunks: [`reply ${index}`], delayMs: 0 }] };
        response.on('close', () => log('model-response-closed', { index }));
        await stream(response, id, reply);
        log('model-reply-done', { index });
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const runtime = await loadNativeRuntime('probe', ROOT);
  const scratchRoot = realpathSync(mkdtempSync(join(tmpdir(), 'probe-')));
  const scratch = mkdtempSync(join(scratchRoot, 'native-runtime-'));
  for (const directory of ['home', 'config', 'tmp']) mkdirSync(join(scratch, directory), { mode: 0o700 });
  const mapping = createToolNameMapping('probe', [
    {
      name: 'act',
      description: 'Record an action',
      parameters: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] },
    },
  ]);
  const abortController = new AbortController();
  const inbox: INativeUserMessage[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  async function* prompt(): AsyncGenerator<INativeUserMessage> {
    for (;;) {
      for (let next = inbox.shift(); next; next = inbox.shift()) yield next;
      if (closed) return;
      await new Promise<void>((resolve) => { wake = resolve; });
    }
  }
  const send = (text: string) => {
    inbox.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
    wake?.();
  };
  const toolServer = createHostToolServer(runtime.toolServer, mapping, 'probe', async (call) => {
    log('handler-start', { id: call.requestCallId });
    const result = await scenario.handler(call, log);
    log('handler-return', { id: call.requestCallId, result });
    return result;
  });
  const launcher = createNativeLauncher({
    provider: 'probe', executable: runtime.executable, scratch, network: 'loopback',
    credential: CREDENTIAL, terminate: abortController.signal,
  });
  const query = runtime.query({
    prompt: prompt(),
    options: {
      abortController, cwd: scratch, model: 'simulated-model', systemPrompt: 'You are the probe host.',
      tools: [], agents: {}, skills: [], plugins: [], settingSources: [],
      settings: { enabledPlugins: {
        'cc-plugin-agents-md@builtin': false, 'cc-plugin-privacy@builtin': false,
        'cc-plugin-plugin-authoring@builtin': false,
      } },
      strictMcpConfig: true,
      mcpServers: { [HOST_TOOL_SERVER_NAME]: {
        type: 'sdk', name: HOST_TOOL_SERVER_NAME, instance: toolServer,
        tools: mapping.entries.map((entry) => ({ name: entry.server, permission_policy: 'always_ask' })),
      } },
      mcpServersDelivery: 'initialize', permissionMode: 'default',
      canUseTool: async (toolName, input, options) => {
        log('canUseTool', { toolName, id: options.toolUseID });
        return { behavior: 'allow', updatedInput: input, toolUseID: String(options.toolUseID) };
      },
      hooks: { PreToolUse: [{ hooks: [async (input) => { log('preToolUse', { id: (input as { tool_use_id?: string }).tool_use_id }); return {}; }], onFailure: 'block' }] },
      persistSession: false, enableFileCheckpointing: false, includePartialMessages: true,
      pathToClaudeCodeExecutable: runtime.executable.path, spawnClaudeCodeProcess: launcher,
      env: nativeEnvironment({ scratch, destination: new URL(baseURL) }),
    },
  }) as unknown as AsyncIterable<unknown> & { close(): void; interrupt(): Promise<unknown> };

  let results = 0;
  const strip = (value: unknown) => {
    const copy = { ...(value as Record<string, unknown>) };
    delete copy['session_id'];
    delete copy['uuid'];
    if (copy['type'] === 'system' && copy['subtype'] === 'init') return { type: 'system', subtype: 'init' };
    return copy;
  };
  const reader = (async () => {
    try {
      for await (const message of query) {
        const m = message as { type?: string; event?: { type?: string; delta?: { type?: string } } };
        if (m.type === 'stream_event') log('stream_event', { event: m.event?.type, delta: m.event?.delta?.type });
        else log('native', strip(message));
        if (m.type === 'result') results += 1;
      }
      log('stream-ended');
    } catch (error) {
      log('stream-error', String(error));
    }
  })();
  const waitFor = async (predicate: () => boolean, ms = 60_000) => {
    const until = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > until) throw new Error('waitFor timed out');
      await pause(20);
    }
  };
  try {
    send('first prompt');
    await scenario.drive({
      interrupt: async () => {
        log('interrupt-call');
        const receipt = await query.interrupt();
        log('interrupt-resolved', receipt);
      },
      events,
      waitFor,
    });
    await waitFor(() => results >= 1);
    await pause(2000); // anything the process does after the interrupted result
    log('turn-2-send');
    send('second prompt');
    await waitFor(() => results >= 2);
    await pause(500);
  } catch (error) {
    log('probe-error', String(error));
  } finally {
    closed = true;
    wake?.();
    abortController.abort();
    try { query.close(); } catch { /* closing */ }
    await Promise.race([reader, pause(3000)]);
    server.close();
    rmSync(scratchRoot, { recursive: true, force: true });
  }
  return { name: scenario.name, events, modelRequests };
}

const act = (id: string): TBlock => ({ type: 'tool_use', id, name: 'mcp__host__act', input: { value: 1 } });
const slowText = (): TBlock => ({ type: 'text', chunks: Array.from({ length: 12 }, (_, i) => `part${i} `), delayMs: 300 });
const textDeltas = (events: { kind: string; data?: unknown }[]) =>
  events.filter((e) => e.kind === 'stream_event' && (e.data as { delta?: string }).delta === 'text_delta').length;

describe('interrupt probe', () => {
  it('records native behaviour on interrupt', async () => {
    const outputs: unknown[] = [];
    // 5. Interrupt while the model streams a tool call's input, after some text.
    outputs.push(await run({
      name: 'mid-tool-input',
      replies: [{ blocks: [{ type: 'text', chunks: ['Writing.'], delayMs: 0 }, { type: 'tool_use', id: 'toolu_partial', name: 'mcp__host__act', input: { value: 1, note: 'x'.repeat(80) }, slowMs: 250 }] }],
      handler: async () => ({ isError: false, content: [{ type: 'text', text: 'effect' }] }),
      drive: async ({ interrupt, events, waitFor }) => {
        await waitFor(() => events.filter((e) => e.kind === 'stream_event' && (e.data as { delta?: string }).delta === 'input_json_delta').length >= 3);
        await interrupt();
      },
    }));
    writeFileSync(OUT, JSON.stringify(outputs, null, 2));
  }, 300_000);
});
