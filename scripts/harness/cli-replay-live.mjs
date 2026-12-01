import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';

import { z } from 'zod';

import { createCliReplaySpendGuard } from './cli-replay-spend.mjs';

const relayPath = '/v1/chat/completions';
const upstreamPath = '/api' + relayPath;
const endpoint = 'https://openrouter.ai' + upstreamPath;
export const model = 'meta-llama/llama-3.3-70b-instruct';
const upstreamProvider = 'deepinfra/turbo';
const providerName = 'DeepInfra';
const bounds = {
  model,
  maxPromptTokens: 131_072,
  maxOutputTokens: 16_384,
  maxPromptNanoUsdPerToken: 100,
  maxOutputNanoUsdPerToken: 320,
};
const ceilingNanoUsd =
  bounds.maxPromptTokens * bounds.maxPromptNanoUsdPerToken +
  bounds.maxOutputTokens * bounds.maxOutputNanoUsdPerToken;
const evidence = z.url({ protocol: /^https$/u });
const contractSchema = z.strictObject({
  endpoint: z.literal(endpoint),
  provider: z.literal(upstreamProvider),
  model: z.literal(model),
  sharedCapacityOnly: z.literal(true),
  validUntil: z.iso.datetime(),
  evidence: z.strictObject({ limits: evidence, pricing: evidence, routing: evidence }),
});
const count = z.number().int().nonnegative();
const requestSchema = z.strictObject({
  model: z.literal(model),
  messages: z
    .array(z.strictObject({ role: z.enum(['system', 'user']), content: z.string() }))
    .min(1),
  stream: z.literal(true),
  stream_options: z.strictObject({ include_usage: z.literal(true) }).optional(),
  max_tokens: count.positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  tools: z
    .array(
      z.strictObject({ type: z.literal('function'), function: z.object({ name: z.string() }) }),
    )
    .optional(),
  tool_choice: z.enum(['auto', 'none']).optional(),
});
const generationId = z.string().regex(/^gen-[A-Za-z0-9_-]{1,123}$/u);
const usageSchema = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  total_tokens: count,
  cost: z.number().nonnegative(),
});
const frameSchema = z.object({
  id: generationId,
  model: z.literal(model),
  provider: z.literal(providerName).optional(),
  choices: z
    .array(
      z.object({
        index: z.literal(0),
        delta: z.object({
          role: z.literal('assistant').optional(),
          content: z.string().nullish(),
          tool_calls: z.tuple([]).nullish(),
          function_call: z.null().optional(),
          audio: z.null().optional(),
        }),
        finish_reason: z.literal('stop').nullable(),
      }),
    )
    .max(1),
  error: z.never().optional(),
  usage: usageSchema.nullish(),
});
const receiptSchema = z.object({
  data: z.object({
    id: generationId,
    model: z.literal(model),
    provider_name: z.literal(providerName),
    is_byok: z.literal(false),
    cancelled: z.literal(false),
    streamed: z.literal(true),
    native_tokens_prompt: count,
    native_tokens_completion: count,
    total_cost: z.number().nonnegative(),
  }),
});

async function readWire(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('Replay wire limit exceeded.');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

function containsCredential(value, keys) {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string' && keys.some((key) => item.includes(key))) return true;
    if (typeof item === 'object' && item !== null)
      pending.push(...Object.keys(item), ...Object.values(item));
  }
  return false;
}

function decode(body, keys) {
  const data = JSON.parse(body);
  if (containsCredential(data, keys)) throw new Error('Credential in replay wire.');
  return data;
}

function nanoUsd(amount) {
  const rounded = Math.round(amount * 1e9);
  if (Number.isSafeInteger(rounded) && rounded / 1e9 === amount) return rounded;
}

function readCompletion(body, keys) {
  let id;
  let finished = false;
  let usage;
  let ended = false;
  const content = [];
  for (const block of body.split(/\r?\n\r?\n/u)) {
    const data = block.split(/\r?\n/u).filter((line) => line.startsWith('data:'));
    if (data.length === 0) continue;
    if (ended) throw new Error('Unexpected replay frame.');
    const payload = data.map((line) => line.slice(5).trimStart()).join('\n');
    if (payload === '[DONE]') {
      ended = true;
      continue;
    }
    const frame = frameSchema.parse(decode(payload, keys));
    id ??= frame.id;
    if (id !== frame.id || usage || (finished && frame.choices.length))
      throw new Error('Inconsistent replay stream.');
    const choice = frame.choices[0];
    if (choice?.delta.content) content.push(choice.delta.content);
    finished ||= choice?.finish_reason === 'stop';
    if (frame.usage) {
      if (!finished) throw new Error('Replay usage precedes completion.');
      usage = frame.usage;
    }
  }
  const billedNanoUsd = nanoUsd(usage?.cost);
  if (
    !ended ||
    !id ||
    !usage ||
    usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens ||
    billedNanoUsd === undefined
  )
    throw new Error('Replay settlement missing.');
  const reply = content.join('');
  if (containsCredential(reply, keys)) throw new Error('Credential in replay reply.');
  return { id, reply, usage, billedNanoUsd };
}

function requestWire(url, { key, ca, body, signal }) {
  return new Promise((resolve, reject) => {
    const headers = { authorization: 'Bearer ' + key };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(body);
    }
    const request = httpsRequest(
      url,
      {
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        ca,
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

async function expectWire(response, contentType) {
  if (
    response.statusCode === 200 &&
    response.headers['content-encoding'] === undefined &&
    response.headers['content-type']?.split(';', 1)[0] === contentType
  )
    return readWire(response);
  response.destroy();
  throw new Error('Unexpected replay route response.');
}

async function getReceipt(route, id, options, keys) {
  const url = new URL('/api/v1/generation', route);
  url.searchParams.set('id', id);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(5_000)]);
  for (const backoff of [0, 250, 750]) {
    if (backoff > 0) await wait(backoff, undefined, { signal });
    const response = await requestWire(url, { ...options, signal });
    if (response.statusCode !== 404)
      return receiptSchema.parse(decode(await expectWire(response, 'application/json'), keys)).data;
    response.destroy();
  }
  throw new Error('Replay receipt unavailable.');
}

function writeCompletion(response, { id, reply, usage }) {
  const frame = (choices, tokens) =>
    'data: ' +
    JSON.stringify({
      id,
      model,
      object: 'chat.completion.chunk',
      created: 0,
      choices,
      usage: tokens,
    }) +
    '\n\n';
  const tokens = {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.total_tokens,
  };
  response
    .writeHead(200, { 'content-type': 'text/event-stream' })
    .end(
      frame([{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }]) +
        frame([{ index: 0, delta: {}, finish_reason: 'stop' }]) +
        frame([], tokens) +
        'data: [DONE]\n\n',
    );
}

export function createCappedChatRelay({ contract, credential, relayCredential, fixture }) {
  const checked = contractSchema.parse(contract);
  const expires = Date.parse(checked.validUntil);
  const isKey = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/u.test(value);
  if (
    expires <= Date.now() ||
    !isKey(credential) ||
    !isKey(relayCredential) ||
    credential === relayCredential
  )
    throw new Error('A current reviewed contract and dedicated credential are required.');
  const route = new URL(fixture?.endpoint ?? endpoint);
  if (
    fixture &&
    (!fixture.ca ||
      route.protocol !== 'https:' ||
      route.hostname !== '127.0.0.1' ||
      route.pathname !== upstreamPath ||
      route.search ||
      route.hash ||
      route.username ||
      route.password)
  )
    throw new Error('Test transport requires a TLS loopback route and certificate.');

  const guard = createCliReplaySpendGuard({ ...bounds, ceilingNanoUsd });
  const keys = [credential, relayCredential];
  const server = createServer(async (incoming, response) => {
    const disconnected = new AbortController();
    response.once('close', () => disconnected.abort());
    try {
      const retry = incoming.headers['x-stainless-retry-count'];
      if (
        incoming.method !== 'POST' ||
        incoming.url !== relayPath ||
        incoming.headersDistinct.authorization?.length !== 1 ||
        incoming.headers.authorization !== 'Bearer ' + relayCredential ||
        incoming.headers['content-encoding'] !== undefined ||
        (retry !== undefined && retry !== '0')
      )
        throw new Error('Unbounded replay request.');

      const input = requestSchema.parse(decode(await readWire(incoming), keys));
      if (expires <= Date.now() || disconnected.signal.aborted)
        throw new Error('Expired replay request.');
      const maxOutputTokens = Math.min(input.max_tokens ?? 64, 64);
      const body = JSON.stringify({
        model,
        max_tokens: maxOutputTokens,
        messages: input.messages,
        stream: true,
        stream_options: { include_usage: true },
        provider: {
          only: [upstreamProvider],
          allow_fallbacks: false,
          require_parameters: true,
          max_price: { prompt: 0.1, completion: 0.32, request: 0 },
        },
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
      });
      let completion;
      const settlement = await guard.attempt({ model, maxOutputTokens }, async () => {
        const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(90_000)]);
        const options = { key: credential, ca: fixture?.ca, signal };
        const upstream = await requestWire(route, { ...options, body });
        completion = readCompletion(await expectWire(upstream, 'text/event-stream'), keys);
        const { id, usage, billedNanoUsd } = completion;
        const receipt = await getReceipt(route, id, options, keys);
        if (
          receipt.id !== id ||
          receipt.native_tokens_prompt !== usage.prompt_tokens ||
          receipt.native_tokens_completion !== usage.completion_tokens ||
          nanoUsd(receipt.total_cost) !== billedNanoUsd ||
          billedNanoUsd >
            usage.prompt_tokens * bounds.maxPromptNanoUsdPerToken +
              usage.completion_tokens * bounds.maxOutputNanoUsdPerToken
        )
          return null;
        return {
          promptTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          billedNanoUsd,
        };
      });
      if (settlement.status === 'reported' && !response.destroyed) {
        writeCompletion(response, completion);
        return;
      }
    } catch {
      // Fail closed without forwarding the upstream body, diagnostic, or credentials.
    }
    if (!response.destroyed)
      response
        .writeHead(400, { 'content-type': 'application/json' })
        .end('{"error":{"message":"Capped chat transport refused the request."}}');
  });
  return { server, snapshot: guard.snapshot };
}
