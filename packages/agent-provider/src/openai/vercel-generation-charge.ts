import { attestProviderBilledCost, verifiedProviderCallUsage } from '@robota-sdk/agent-core';

import type { TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const BASE_URL = 'https://ai-gateway.vercel.sh/v1';
const GENERATION_ID = /^gen_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;
const LOOKUP_DEADLINE_MS = 3_000;
const INGESTION_RETRY_MS = 2_000;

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
export function vercelChatCharge(client: OpenAI, route: IChatRoute, signal?: AbortSignal) {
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
    const charge = valid && id !== undefined && counts !== undefined &&
      reply.metadata?.['model'] === route.model && usage.provenance === 'complete' &&
      usage.promptTokens === counts.prompt && usage.completionTokens === counts.completion &&
      usage.totalTokens === counts.total
      ? await lookUpCharge(client, { id, model: route.model }, signal)
      : null;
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
    const response = await client.get<unknown>(url, {
      fetchOptions: { redirect: 'error' },
      maxRetries: 0,
      timeout: LOOKUP_DEADLINE_MS,
      signal,
    }).asResponse();
    if (response.redirected || response.url !== url) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    const body: unknown = await response.json();
    return signal.aborted ? null : parseCharge(body, generation);
  } catch (error) {
    return typeof error === 'object' && error !== null && 'status' in error && error.status === 404
      ? 'not-ingested'
      : null;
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
