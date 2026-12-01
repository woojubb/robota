import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { createCliReplaySpendGuard } from './cli-replay-spend.mjs';
import { isEntryPoint } from './entrypoint.mjs';

const path = '/v1/messages';
const maxWireBytes = 2 * 1024 * 1024;
const positive = z.number().int().positive();
const contractSchema = z.strictObject({
  surface: z.literal('messages-sse-text-and-client-tools'),
  endpoint: z.url({ protocol: /^https$/u }),
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u),
  apiVersion: z.iso.date(),
  validUntil: z.iso.datetime(),
  evidence: z.strictObject({
    limits: z.url({ protocol: /^https$/u }),
    pricing: z.url({ protocol: /^https$/u }),
    routing: z.url({ protocol: /^https$/u }),
  }),
  maxPromptTokens: positive,
  maxOutputTokens: positive,
  maxPromptNanoUsdPerToken: positive,
  maxOutputNanoUsdPerToken: positive,
});
const text = z.strictObject({
  type: z.literal('text'),
  text: z.string(),
  cache_control: z
    .strictObject({
      type: z.literal('ephemeral'),
      ttl: z.literal('5m').optional(),
    })
    .optional(),
});
const plainContent = z.union([z.string(), z.array(text)]);
const clientTool = z.strictObject({
  name: z.string().min(1),
  description: z.string().optional(),
  input_schema: z.looseObject({ type: z.literal('object') }),
});
const messageSchema = z.strictObject({
  model: contractSchema.shape.model,
  max_tokens: positive,
  stream: z.literal(true),
  messages: z
    .array(z.strictObject({ role: z.enum(['user', 'assistant']), content: plainContent }))
    .min(1),
  system: plainContent.optional(),
  temperature: z.number().min(0).max(1).optional(),
  tools: z.array(clientTool).optional(),
  tool_choice: z.strictObject({ type: z.enum(['auto', 'none']) }).optional(),
});

async function readWire(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxWireBytes) throw new Error('Replay wire limit exceeded.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function requestOnce(endpoint, headers, body, signal) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      endpoint,
      {
        method: 'POST',
        agent: false,
        rejectUnauthorized: true,
        headers,
        signal,
      },
      resolve,
    );
    request.once('error', reject);
    request.end(body);
  });
}

const observedFields = [
  'input_tokens',
  'output_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
];

function containsCredential(value, key) {
  const pending = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item === 'string' && item.includes(key)) return true;
    if (typeof item === 'object' && item !== null) {
      for (const [name, child] of Object.entries(item)) {
        if (name.includes(key)) return true;
        pending.push(child);
      }
    }
  }
  return false;
}

function readObservation(bytes, model, key) {
  try {
    const frames = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r?\n\r?\n/u);
    const counts = {};
    let started = false;
    let stopped = false;
    let terminalOutputTokens;
    for (const frame of frames) {
      const lines = frame.split(/\r?\n/u);
      const data = lines.filter((line) => line.startsWith('data:'));
      if (data.length === 0) continue;
      const event = JSON.parse(data.map((line) => line.slice(5)).join('\n'));
      if (containsCredential(event, key)) return null;
      if (
        lines
          .find((line) => line.startsWith('event:'))
          ?.slice(6)
          .trim() !== event.type
      )
        return null;
      if (event.type === 'ping') continue;
      if (
        stopped ||
        event.type === 'error' ||
        event.content_block?.type === 'fallback' ||
        (event.model !== undefined && event.model !== model) ||
        (event.delta?.model !== undefined && event.delta.model !== model)
      )
        return null;
      let usage;
      switch (event.type) {
        case 'message_start':
          if (started || event.message?.model !== model) return null;
          started = true;
          usage = event.message.usage;
          break;
        case 'message_delta':
          if (!started) return null;
          usage = event.usage;
          terminalOutputTokens = usage?.output_tokens;
          break;
        case 'message_stop':
          stopped = true;
          break;
      }
      if (!usage) continue;
      for (const field of observedFields) {
        if (usage[field] === undefined) continue;
        if (!Number.isSafeInteger(usage[field]) || usage[field] < 0) return null;
        counts[field] = Math.max(counts[field] ?? 0, usage[field]);
      }
    }
    if (
      !started ||
      !stopped ||
      counts.input_tokens === undefined ||
      terminalOutputTokens === undefined ||
      terminalOutputTokens !== counts.output_tokens
    )
      return null;
    const read = counts.cache_read_input_tokens;
    const write = counts.cache_creation_input_tokens;
    return {
      promptTokens: counts.input_tokens + (read ?? 0) + (write ?? 0),
      outputTokens: terminalOutputTokens,
      ...(read === undefined ? {} : { cacheReadTokens: read }),
      ...(write === undefined ? {} : { cacheWriteTokens: write }),
    };
  } catch {
    return null;
  }
}

function refuse(response) {
  if (!response.destroyed) {
    response.writeHead(400, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'Capped message transport refused the request.',
        },
      }),
    );
  }
}

/**
 * A valid file records an operator-reviewed provider guarantee; the file is not independent proof
 * of it. The configured surface must enforce the prompt and output maxima, route only to the
 * named model (including no fallback), and charge only the covered token rates.
 */
function createLiveServer({ endpoint, model, contract, ceilingNanoUsd }) {
  const checked = contractSchema.safeParse(contract);
  if (!checked.success || checked.data.endpoint !== endpoint || checked.data.model !== model) {
    throw new Error('Invalid live contract.');
  }
  const route = new URL(endpoint);
  const expires = Date.parse(checked.data.validUntil);
  if (
    route.href !== endpoint ||
    route.pathname !== path ||
    route.username ||
    route.password ||
    route.search ||
    route.hash ||
    !Number.isFinite(expires) ||
    expires <= Date.now()
  ) {
    throw new Error('Invalid live route.');
  }
  const guard = createCliReplaySpendGuard({ ...checked.data, ceilingNanoUsd });
  return createServer(async (incoming, response) => {
    const disconnected = new AbortController();
    response.once('close', () => disconnected.abort());
    try {
      const keys = incoming.headersDistinct['x-api-key'];
      const key = keys?.length === 1 ? keys[0] : undefined;
      const retry = incoming.headers['x-stainless-retry-count'];
      if (
        incoming.method !== 'POST' ||
        incoming.url !== path ||
        !key ||
        (retry !== undefined && retry !== '0') ||
        incoming.headers['content-encoding'] !== undefined
      ) {
        refuse(response);
        return;
      }
      const raw = await readWire(incoming);
      if (raw.includes(key)) {
        refuse(response);
        return;
      }
      const body = messageSchema.safeParse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)),
      );
      if (!body.success || expires <= Date.now() || disconnected.signal.aborted) {
        refuse(response);
        return;
      }
      const encoded = JSON.stringify(body.data);
      if (encoded.includes(key) || containsCredential(body.data, key)) {
        refuse(response);
        return;
      }
      let reply;
      const result = await guard.attempt(
        { model: body.data.model, maxOutputTokens: body.data.max_tokens },
        async () => {
          const upstream = await requestOnce(
            route,
            {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(encoded),
              'anthropic-version': checked.data.apiVersion,
              'x-api-key': key,
            },
            encoded,
            AbortSignal.any([disconnected.signal, AbortSignal.timeout(90_000)]),
          );
          if (
            upstream.statusCode !== 200 ||
            upstream.headers['content-encoding'] !== undefined ||
            upstream.headers['content-type']?.split(';', 1)[0] !== 'text/event-stream'
          ) {
            upstream.destroy();
            // An unexpected response cannot establish usage on this route.
            return null;
          }
          reply = await readWire(upstream);
          return reply.includes(key) ? null : readObservation(reply, model, key);
        },
      );
      process.stdout.write(JSON.stringify(result) + '\n');
      if (result.status === 'reported' && !response.destroyed) {
        response.writeHead(200, { 'content-type': 'text/event-stream' }).end(reply);
      } else {
        refuse(response);
      }
    } catch {
      refuse(response);
    }
  });
}

function main() {
  const { values } = parseArgs({
    options: {
      live: { type: 'boolean' },
      endpoint: { type: 'string' },
      model: { type: 'string' },
      contract: { type: 'string' },
      'ceiling-nano-usd': { type: 'string' },
    },
  });
  if (
    !values.live ||
    !values.endpoint ||
    !values.model ||
    !values.contract ||
    !/^[1-9]\d*$/u.test(values['ceiling-nano-usd'] ?? '')
  ) {
    throw new Error('Explicit live configuration is required.');
  }
  const server = createLiveServer({
    endpoint: values.endpoint,
    model: values.model,
    contract: JSON.parse(readFileSync(values.contract, 'utf8')),
    ceilingNanoUsd: Number(values['ceiling-nano-usd']),
  });
  server.on('error', () => {
    process.stderr.write('Unable to bind the capped message transport.\n');
    process.exitCode = 1;
  });
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(
      JSON.stringify({ baseUrl: 'http://127.0.0.1:' + server.address().port }) + '\n',
    );
  });
}

if (isEntryPoint(import.meta)) {
  try {
    main();
  } catch {
    process.stderr.write(
      'Capped message transport requires --live --endpoint <https URL> --model <id> --contract <reviewed JSON> --ceiling-nano-usd <integer>.\n',
    );
    process.exitCode = 1;
  }
}
