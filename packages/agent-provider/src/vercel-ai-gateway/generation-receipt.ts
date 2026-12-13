import { DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL } from './defaults';

import type OpenAI from 'openai';

const LOOKUP_DEADLINE_MS = 3_000;
const INGESTION_RETRY_MS = 2_000;
const MAX_RECEIPT_BYTES = 64 * 1024;

interface IGeneration {
  id: string;
  model: string;
}

/**
 * The gateway's receipt for one generation: USD for the whole call, or null when the receipt is
 * missing, unreadable, from anywhere but the gateway's own URL, for another generation or model, or
 * for a bring-your-own-key call the gateway did not bill. Never throws.
 */
export async function lookUpGenerationCharge(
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
    await new Promise<void>((resolve) => {
      retryTimer = setTimeout(resolve, INGESTION_RETRY_MS);
    });
    if (signal.aborted) return null;
    const second = await readReceipt(client, generation, signal);
    return second === 'not-ingested' ? null : second;
  }

  let stopWaiting: () => void = () => undefined;
  const aborted = new Promise<null>((resolve) => {
    stopWaiting = () => resolve(null);
  });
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
  const url = `${DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL}/generation?id=${generation.id}`;
  try {
    const response = await fetchReceipt(client, url, signal);
    if (!response) return null;
    const trusted = response.url === url && !response.redirected && !signal.aborted;
    if (
      !trusted ||
      !response.ok ||
      Number(response.headers.get('content-length')) > MAX_RECEIPT_BYTES
    ) {
      void response.body?.cancel().catch(() => undefined);
      return trusted && response.status === 404 ? 'not-ingested' : null;
    }
    return parseCharge(await readReceiptBody(response, signal), generation);
  } catch {
    return null;
  }
}

/**
 * The call's own client sends the request, so its fetch, key and headers apply. Its normal request
 * path buffers an HTTP error body and follows redirects, so the prepared request goes through the
 * client's raw transport instead, with redirects refused.
 */
async function fetchReceipt(
  client: OpenAI,
  url: string,
  signal: AbortSignal,
): Promise<Response | null> {
  if (signal.aborted) return null;
  // A key given as a function is asked for once for this request, as the SDK does for every request.
  await client._callApiKey();
  const bounds = { maxRetries: 0, timeout: LOOKUP_DEADLINE_MS, signal };
  const { req, url: resolvedUrl } = await client.buildRequest({
    method: 'get',
    path: url,
    ...bounds,
  });
  if (resolvedUrl !== url || signal.aborted) return null;
  return client.fetchWithTimeout(
    url,
    { ...req, method: 'GET', body: null, redirect: 'error', signal },
    LOOKUP_DEADLINE_MS,
    new AbortController(),
  );
}

async function readReceiptBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(MAX_RECEIPT_BYTES);
  let size = 0;
  let ended = false;
  const cancel = (): void => {
    void reader.cancel().catch(() => undefined);
  };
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
    typeof receipt !== 'object' ||
    receipt === null ||
    !('id' in receipt) ||
    receipt.id !== generation.id ||
    !('model' in receipt) ||
    receipt.model !== generation.model ||
    !('is_byok' in receipt) ||
    receipt.is_byok !== false ||
    !('total_cost' in receipt) ||
    typeof receipt.total_cost !== 'number' ||
    !Number.isFinite(receipt.total_cost) ||
    receipt.total_cost < 0
  ) {
    return null;
  }
  return receipt.total_cost;
}
