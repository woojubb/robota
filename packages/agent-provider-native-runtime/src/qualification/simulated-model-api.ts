import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One block of a simulated model reply. */
export type TSimulatedBlock =
  /** With `wordDelayMs`, the text streams one word at a time, so a turn can be cancelled mid-reply. */
  | { readonly type: 'text'; readonly text: string; readonly wordDelayMs?: number }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: Record<string, unknown>;
    };

export interface ISimulatedReply {
  readonly blocks: readonly TSimulatedBlock[];
  readonly cacheUsage?: { readonly readTokens: number; readonly writeTokens: number };
}

/** What the simulated service saw: enough to check routing, credentials and the offered tools. */
export interface IRecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly apiKeyHeader: boolean;
  /** When the whole reply had been written (model-loop requests only). */
  repliedAt?: number;
  readonly body: {
    readonly stream?: boolean;
    readonly tools?: readonly { name?: string; type?: string }[];
    readonly messages?: readonly { role: string; content: unknown }[];
  };
}

/** The reply to the n-th model-loop request of the scenario (the one carrying the host's tools). */
export type TScenario = (request: IRecordedRequest, index: number) => ISimulatedReply;

/** Tool results the native runtime sent back in a request, by tool-use id. */
export function toolResultsOf(
  request: IRecordedRequest,
): Map<string, { text: string; isError: boolean }> {
  const results = new Map<string, { text: string; isError: boolean }>();
  for (const message of request.body.messages ?? []) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue;
    for (const block of message.content as {
      type?: string;
      tool_use_id?: string;
      is_error?: boolean;
      content?: unknown;
    }[]) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const parts = Array.isArray(block.content)
        ? (block.content as { type?: string; text?: string }[])
        : [];
      const text =
        typeof block.content === 'string'
          ? block.content
          : parts
              .filter((part) => part.type === 'text')
              .map((part) => part.text ?? '')
              .join('');
      results.set(block.tool_use_id, { text, isError: block.is_error === true });
    }
  }
  return results;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Stream `reply` as the model API's server-sent events. Tool blocks are spaced out so the native
 * runtime can start on the first call before the second exists: the provider must still hold
 * every approval until the whole frame is known.
 */
async function streamReply(
  response: ServerResponse,
  id: string,
  model: string,
  reply: ISimulatedReply,
): Promise<void> {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (event: string, data: unknown): void => {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  send('message_start', {
    type: 'message_start',
    message: {
      id,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: 12,
        output_tokens: 1,
        cache_creation_input_tokens: reply.cacheUsage?.writeTokens ?? 0,
        cache_read_input_tokens: reply.cacheUsage?.readTokens ?? 0,
      },
    },
  });
  let index = 0;
  for (const block of reply.blocks) {
    if (block.type === 'text') {
      send('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      });
      const pieces =
        block.wordDelayMs === undefined ? [block.text] : (block.text.match(/\S+\s*/g) ?? []);
      for (const piece of pieces) {
        // The client went away (the turn was cancelled): stop streaming.
        if (response.destroyed) return;
        send('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'text_delta', text: piece },
        });
        if (block.wordDelayMs !== undefined) await pause(block.wordDelayMs);
      }
    } else {
      send('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      send('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    send('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
    if (block.type === 'tool_use') await pause(250);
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

function replyMessage(id: string, model: string, reply: ISimulatedReply): unknown {
  return {
    id,
    type: 'message',
    role: 'assistant',
    model,
    content: reply.blocks.map((block) =>
      block.type === 'text' ? { type: 'text', text: block.text } : { ...block },
    ),
    stop_reason: reply.blocks.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 12,
      output_tokens: 20,
      cache_creation_input_tokens: reply.cacheUsage?.writeTokens ?? 0,
      cache_read_input_tokens: reply.cacheUsage?.readTokens ?? 0,
    },
  };
}

export interface ISimulatedModelApi {
  readonly baseURL: string;
  readonly requests: readonly IRecordedRequest[];
  /** Requests that carried the host's tools: the native model loop. */
  readonly modelLoop: readonly IRecordedRequest[];
  setScenario(scenario: TScenario): void;
  close(): Promise<void>;
}

/**
 * A model service on 127.0.0.1 that answers the native runtime from a fixed script. It serves only
 * this machine and records every request it receives.
 */
export async function startSimulatedModelApi(): Promise<ISimulatedModelApi> {
  const requests: IRecordedRequest[] = [];
  const modelLoop: IRecordedRequest[] = [];
  let scenario: TScenario = () => ({ blocks: [{ type: 'text', text: 'No scenario.' }] });
  let counter = 0;
  const server = createServer((request, response) => {
    void (async () => {
      const raw = await readBody(request);
      let body: IRecordedRequest['body'] = {};
      try {
        body = raw.length > 0 ? (JSON.parse(raw) as IRecordedRequest['body']) : {};
      } catch {
        body = {};
      }
      const authorization = request.headers.authorization;
      const recorded: IRecordedRequest = {
        method: request.method ?? '',
        path: (request.url ?? '').split('?')[0] ?? '',
        authorization: typeof authorization === 'string' ? authorization : undefined,
        apiKeyHeader: request.headers['x-api-key'] !== undefined,
        body,
      };
      requests.push(recorded);
      if (recorded.method !== 'POST' || recorded.path !== '/v1/messages') {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'not_found_error', message: 'not simulated' },
          }),
        );
        return;
      }
      counter += 1;
      const id = `msg_simulated_${counter}`;
      const model = 'simulated-model';
      let reply: ISimulatedReply;
      if ((body.tools?.length ?? 0) > 0) {
        modelLoop.push(recorded);
        reply = scenario(recorded, modelLoop.length - 1);
      } else {
        reply = { blocks: [{ type: 'text', text: 'Simulated auxiliary reply.' }] };
      }
      if (body.stream === true) await streamReply(response, id, model, reply);
      else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(replyMessage(id, model, reply)));
      }
      recorded.repliedAt = Date.now();
    })().catch((error: unknown) => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ type: 'error', error: { type: 'api_error', message: String(error) } }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}`,
    requests,
    modelLoop,
    setScenario: (next) => {
      scenario = next;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
