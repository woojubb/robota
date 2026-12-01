// A model service on 127.0.0.1 for MODE=simulated, adapted from the package's loopback
// qualification (packages/agent-provider-native-runtime/src/qualification/simulated-model-api.ts):
// it answers the native runtime from a script, streams server-sent events, records every request
// and counts the model requests, so the request cap can be checked exactly. The script decides each
// reply from the markers in the conversation and the tool results already returned.
import { createServer } from 'node:http';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tool results the native runtime sent back in a request, by tool-use id. */
export function toolResultsOf(body) {
  const results = new Map();
  for (const message of body.messages ?? []) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const text =
        typeof block.content === 'string'
          ? block.content
          : (Array.isArray(block.content) ? block.content : [])
              .filter((part) => part?.type === 'text')
              .map((part) => part.text ?? '')
              .join('');
      results.set(block.tool_use_id, { text, isError: block.is_error === true });
    }
  }
  return results;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const USAGE_IN = 12;
const USAGE_OUT = 20;

async function streamReply(response, id, model, reply) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('message_start', {
    type: 'message_start',
    message: {
      id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: USAGE_IN, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  });
  let index = 0;
  for (const block of reply.blocks) {
    if (block.type === 'text') {
      send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
    } else {
      send('content_block_start', {
        type: 'content_block_start', index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      send('content_block_delta', {
        type: 'content_block_delta', index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    send('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
    // Spaced so the native runtime could start a call before its frame is complete.
    if (block.type === 'tool_use') await pause(200);
  }
  const usesTools = reply.blocks.some((block) => block.type === 'tool_use');
  send('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: usesTools ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: USAGE_OUT },
  });
  send('message_stop', { type: 'message_stop' });
  response.end();
}

/**
 * Start the service. `script(body, request)` returns `{ blocks }` for a model-loop request (one that
 * carries tools); a request without tools gets a short auxiliary reply and is counted separately.
 */
export async function startSimulatedApi(script) {
  const requests = [];
  let counter = 0;
  const server = createServer((request, response) => {
    void (async () => {
      const raw = await readBody(request);
      let body = {};
      try {
        body = raw.length > 0 ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const recorded = {
        at: Date.now(),
        method: request.method ?? '',
        path: (request.url ?? '').split('?')[0] ?? '',
        authorization: typeof request.headers.authorization === 'string' ? request.headers.authorization : undefined,
        apiKeyHeader: request.headers['x-api-key'] !== undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        stream: body.stream === true,
        toolNames: (body.tools ?? []).map((tool) => tool.name),
        modelLoop: (body.tools?.length ?? 0) > 0,
        body,
      };
      requests.push(recorded);
      if (recorded.method !== 'POST' || recorded.path !== '/v1/messages') {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'not simulated' } }));
        return;
      }
      counter += 1;
      const id = `msg_simulated_${counter}`;
      const reply = recorded.modelLoop
        ? script(body, recorded)
        : { blocks: [{ type: 'text', text: 'Simulated auxiliary reply.' }] };
      recorded.reply = reply.blocks.map((block) => (block.type === 'text' ? { type: 'text' } : { type: 'tool_use', id: block.id, name: block.name }));
      if (body.stream === true) await streamReply(response, id, recorded.model ?? 'simulated', reply);
      else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          id, type: 'message', role: 'assistant', model: recorded.model ?? 'simulated',
          content: reply.blocks,
          stop_reason: reply.blocks.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: USAGE_IN, output_tokens: USAGE_OUT, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        }));
      }
      recorded.repliedAt = Date.now();
    })().catch((error) => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: String(error) } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseURL: `http://127.0.0.1:${port}`,
    requests,
    usagePerRequest: { input: USAGE_IN, output: USAGE_OUT },
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
