import { attestProviderBilledCost, verifiedProviderCallUsage } from '@robota-sdk/agent-core';

import type { IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const BASE_URL = 'https://ai-gateway.vercel.sh/v1';
const GENERATION_ID = /^gen_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;
const LOOKUP_DEADLINE_MS = 3_000;
const INGESTION_RETRY_MS = 2_000;
const MAX_RECEIPT_BYTES = 64 * 1024;

interface IChatRoute {
  baseUrl: string;
  responseUrl?: string;
  responseRedirected?: boolean;
  model: string;
}

interface IChatTokenCounts {
  prompt: number;
  completion: number;
  total: number;
}

/** Keep the generation and usage evidence private to the provider call that produced it. */
export function vercelChatCharge(
  client: OpenAI,
  route: IChatRoute,
  options?: Pick<IChatOptions, 'signal' | 'onInferenceComplete'>,
) {
  if (route.baseUrl !== BASE_URL && route.baseUrl !== `${BASE_URL}/`) return undefined;

  let valid = route.responseUrl === `${BASE_URL}/chat/completions` && !route.responseRedirected;
  let id: string | undefined;
  let counts: IChatTokenCounts | undefined;
  let firstChoiceSeen = false;
  let usageChunk: OpenAI.Chat.ChatCompletionChunk | undefined;

  function observeCompletion(response: OpenAI.Chat.ChatCompletion): void {
    if (!isGenerationId(response.id) || response.model !== route.model) {
      valid = false;
      return;
    }
    id = response.id;
    counts = readTokenCounts(response.usage);
  }

  function observeChunk(chunk: OpenAI.Chat.ChatCompletionChunk): void {
    if (chunk.id != null) {
      if (!isGenerationId(chunk.id) || (id !== undefined && chunk.id !== id)) valid = false;
      else id = chunk.id;
    }
    if (chunk.model != null && chunk.model !== route.model) valid = false;

    if (!Array.isArray(chunk.choices)) {
      valid = false;
      return;
    }
    if (chunk.choices.length > 0 && !firstChoiceSeen) {
      firstChoiceSeen = true;
      if (!isGenerationId(chunk.id) || chunk.model !== route.model) valid = false;
    }
    if (counts && !hasOnlyTerminalMetadata(chunk.choices)) valid = false;

    if (chunk.usage == null) return;
    const next = readTokenCounts(chunk.usage);
    if (
      !firstChoiceSeen ||
      !chunk.choices.every((choice) => typeof choice.finish_reason === 'string') ||
      next === undefined ||
      (counts && (next.prompt !== counts.prompt || next.completion !== counts.completion))
    ) {
      valid = false;
    }
    counts = next;
    usageChunk = chunk;
  }

  async function attest(reply: TUniversalMessage): Promise<TUniversalMessage> {
    const usage = verifiedProviderCallUsage(reply);
    if (
      !valid || id === undefined || counts === undefined || options?.signal?.aborted ||
      reply.metadata?.['model'] !== route.model || usage.provenance !== 'complete' ||
      usage.promptTokens !== counts.prompt || usage.completionTokens !== counts.completion ||
      usage.totalTokens !== counts.total
    ) return attestProviderBilledCost(reply, null);
    options?.onInferenceComplete?.();
    const charge = await lookUpCharge(client, { id, model: route.model }, options?.signal);
    return attestProviderBilledCost(reply, charge);
  }

  return { observeCompletion, observeChunk, isUsageChunk: (chunk: OpenAI.Chat.ChatCompletionChunk) => chunk === usageChunk, attest };
}

function hasOnlyTerminalMetadata(choices: OpenAI.Chat.ChatCompletionChunk['choices']): boolean {
  return choices.every((choice) =>
    typeof choice.finish_reason === 'string' &&
    Object.entries(choice.delta ?? {}).every(([field, value]) =>
      field === 'role' || value == null || value === '' || (Array.isArray(value) && value.length === 0),
    ),
  );
}

function isGenerationId(value: unknown): value is string {
  return typeof value === 'string' && GENERATION_ID.test(value);
}

function readTokenCounts(usage: OpenAI.CompletionUsage | undefined): IChatTokenCounts | undefined {
  if (!usage) return undefined;
  const { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total } = usage;
  return Number.isSafeInteger(prompt) && prompt >= 0 &&
    Number.isSafeInteger(completion) && completion >= 0 &&
    Number.isSafeInteger(total) && total === prompt + completion
    ? { prompt, completion, total }
    : undefined;
}

interface IGeneration {
  id: string;
  model: string;
}

async function lookUpCharge(
  client: OpenAI,
  generation: IGeneration,
  callerSignal?: AbortSignal,
): Promise<number | null> {
  const deadline = AbortSignal.timeout(LOOKUP_DEADLINE_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
  if (signal.aborted) return null;

  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  async function lookup(): Promise<number | null> {
    const first = await readReceipt(client, generation, signal);
    if (first !== 'not-ingested') return first;
    if (signal.aborted) return null;
    // Completed generations are ingested asynchronously and initially return HTTP 404.
    await new Promise<void>((resolve) => { retryTimer = setTimeout(resolve, INGESTION_RETRY_MS); });
    if (signal.aborted) return null;
    const second = await readReceipt(client, generation, signal);
    return second === 'not-ingested' ? null : second;
  }

  let stopWaiting: () => void = () => undefined;
  const aborted = new Promise<null>((resolve) => { stopWaiting = () => resolve(null); });
  signal.addEventListener('abort', stopWaiting, { once: true });
  try {
    // The SDK's request timeout stops at response headers. Also bound the body and retry wait.
    return await Promise.race([lookup(), aborted]);
  } finally {
    clearTimeout(retryTimer);
    signal.removeEventListener('abort', stopWaiting);
  }
}

async function readReceipt(
  client: OpenAI,
  generation: IGeneration,
  signal: AbortSignal,
): Promise<number | null | 'not-ingested'> {
  const url = `${BASE_URL}/generation?id=${generation.id}`;
  try {
    const response = await fetchReceipt(client, url, signal);
    if (!response) return null;
    const trusted = response.url === url && !response.redirected && !signal.aborted;
    if (!trusted || !response.ok || Number(response.headers.get('content-length')) > MAX_RECEIPT_BYTES) {
      void response.body?.cancel().catch(() => undefined);
      return trusted && response.status === 404 ? 'not-ingested' : null;
    }
    return parseCharge(await readReceiptBody(response, signal), generation);
  } catch {
    return null;
  }
}

type TSdkRequestOptions = Parameters<OpenAI['buildRequest']>[0];

async function fetchReceipt(client: OpenAI, url: string, signal: AbortSignal): Promise<Response | null> {
  // Retain the SDK's documented protected hooks for key refresh and signing. Its normal
  // request path buffers HTTP error bodies, so use the same client's raw transport after preparation.
  const prepareOptions: unknown = Reflect.get(client, 'prepareOptions');
  const prepareRequest: unknown = Reflect.get(client, 'prepareRequest');
  if (signal.aborted || typeof prepareOptions !== 'function' || typeof prepareRequest !== 'function') return null;

  const bounds = { maxRetries: 0, timeout: LOOKUP_DEADLINE_MS, signal };
  const options: TSdkRequestOptions = { method: 'get', path: url, ...bounds };
  await Reflect.apply(prepareOptions, client, [options]);
  if (options.path !== url || options.method !== 'get' || options.body != null || signal.aborted) return null;
  const preparedOptions: TSdkRequestOptions = { ...options, ...bounds };
  const { req, url: resolvedUrl } = await client.buildRequest(preparedOptions);
  if (resolvedUrl !== url || signal.aborted) return null;

  const request: RequestInit = { ...req, method: 'get', body: null, redirect: 'error', signal };
  const context = { url: resolvedUrl, options: preparedOptions };
  await Reflect.apply(prepareRequest, client, [request, context]);
  if (context.url !== url || request.method?.toUpperCase() !== 'GET' || request.body != null || signal.aborted) {
    return null;
  }
  return client.fetchWithTimeout(
    url, { ...request, method: 'GET', body: null, redirect: 'error', signal },
    LOOKUP_DEADLINE_MS, new AbortController(),
  );
}

async function readReceiptBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(MAX_RECEIPT_BYTES);
  let size = 0;
  let ended = false;
  const cancel = (): void => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        if (signal.aborted) return null;
        const body: unknown = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)),
        );
        return body;
      }
      if (size + value.byteLength > MAX_RECEIPT_BYTES) return null;
      bytes.set(value, size);
      size += value.byteLength;
    }
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

function parseCharge(body: unknown, generation: IGeneration): number | null {
  if (typeof body !== 'object' || body === null || !('data' in body)) return null;
  const receipt = body.data;
  if (
    typeof receipt !== 'object' || receipt === null ||
    !('id' in receipt) || receipt.id !== generation.id ||
    !('model' in receipt) || receipt.model !== generation.model ||
    !('is_byok' in receipt) || receipt.is_byok !== false ||
    !('total_cost' in receipt) || typeof receipt.total_cost !== 'number' ||
    !Number.isFinite(receipt.total_cost) || receipt.total_cost < 0
  ) return null;
  return receipt.total_cost;
}
