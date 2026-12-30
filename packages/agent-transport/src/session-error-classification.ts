/**
 * What the `error` wire frame should say about a session failure, beyond its raw `message`.
 * A renderer maps `code` to one plain sentence with the next step, keeping `message` behind a
 * "Details" disclosure — see `agent-ui-web`'s `SessionNotices`.
 *
 * Walks wrapped layers (`originalError`/`cause`, a few deep) because a higher-level catch can wrap the
 * provider's own typed error in another one (e.g. a "Conversation failed" `ProviderError`) before it
 * reaches here — the same reason `agent-core`'s `classifyProviderFailure` walks layers rather than
 * looking at the outermost error alone.
 */

import {
  AuthenticationError,
  ModelNotAvailableError,
  NetworkError,
  ProviderError,
  RateLimitError,
  wrappedErrorLayers,
} from '@robota-sdk/agent-core';

import type { TSessionErrorCode } from '@robota-sdk/agent-interface/session';

export interface ISessionErrorClassification {
  code?: TSessionErrorCode;
  provider?: string;
  retryAfterSeconds?: number;
  /** For `code: 'model_unavailable'`, the model the request tried, when the failure named one. */
  model?: string;
}

/**
 * Classify a session failure for the wire, or leave it uncoded when it names no provider at all —
 * an unrelated internal failure then reaches the client as its raw `message`, with no code.
 */
export function classifySessionErrorForWire(error: unknown): ISessionErrorClassification {
  // A generic ProviderError never wins outright — a wrapper (e.g. "Conversation failed") can sit
  // above the real, more specific cause, so it is kept only as a fallback while deeper layers are
  // still searched for one of the specific types below.
  let fallback: ISessionErrorClassification | undefined;
  for (const layer of wrappedErrorLayers(error)) {
    if (layer instanceof AuthenticationError) {
      return { code: 'auth', ...(layer.provider !== undefined && { provider: layer.provider }) };
    }
    if (layer instanceof RateLimitError) {
      return {
        code: 'rate_limit',
        ...(layer.provider !== undefined && { provider: layer.provider }),
        ...(layer.retryAfter !== undefined && { retryAfterSeconds: layer.retryAfter }),
      };
    }
    if (layer instanceof ModelNotAvailableError) {
      return {
        code: 'model_unavailable',
        provider: layer.provider,
        ...(layer.model !== undefined && { model: layer.model }),
      };
    }
    if (layer instanceof NetworkError) {
      return { code: 'network', ...(layer.provider !== undefined && { provider: layer.provider }) };
    }
    if (fallback === undefined && layer instanceof ProviderError) {
      fallback = { code: 'provider', provider: layer.provider };
    }
  }
  return fallback ?? {};
}
