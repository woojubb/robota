/**
 * ContextWindowTracker — tracks token usage and context window state.
 *
 * Extracted from Session to separate context monitoring from conversation management.
 */

import { estimateContextTokensFromMessages } from '@robota-sdk/agent-core';

import type { IContextWindowState, TUniversalMessage } from '@robota-sdk/agent-core';

/** Percentage conversion factor */
const PERCENT = 100;

/** Auto-compact when context usage reaches this fraction */
export const AUTO_COMPACT_THRESHOLD = 0.835;

export type TAutoCompactThreshold = number | false;

export class ContextWindowTracker {
  private contextUsedTokens = 0;
  private autoCompactThreshold: TAutoCompactThreshold;

  /**
   * `readWindow` is asked every time the window matters, so a model switch or a provider swap is
   * followed with nothing to update here. It answers undefined when nobody stated a window.
   */
  constructor(
    private readonly readWindow: () => number | undefined,
    autoCompactThreshold?: TAutoCompactThreshold,
  ) {
    this.autoCompactThreshold = normalizeAutoCompactThreshold(autoCompactThreshold);
  }

  /** Get current context window state; the window share is absent when no window is known. */
  getContextState(): IContextWindowState {
    const maxTokens = this.readWindow();
    if (maxTokens === undefined) return { usedTokens: this.contextUsedTokens };
    const usedPercentage = Math.min(PERCENT, (this.contextUsedTokens / maxTokens) * PERCENT);
    return {
      maxTokens,
      usedTokens: this.contextUsedTokens,
      usedPercentage: Math.round(usedPercentage * PERCENT) / PERCENT,
      remainingPercentage: Math.round((PERCENT - usedPercentage) * PERCENT) / PERCENT,
    };
  }

  /** Whether auto-compaction threshold has been exceeded; never when no window is known. */
  shouldAutoCompact(requestMessages?: TUniversalMessage[]): boolean {
    if (this.autoCompactThreshold === false) {
      return false;
    }
    const maxTokens = this.readWindow();
    if (maxTokens === undefined) return false;
    const usedTokens = requestMessages
      ? estimateContextTokensFromMessages(requestMessages).usedTokens
      : this.contextUsedTokens;
    return usedTokens >= maxTokens * this.autoCompactThreshold;
  }

  /** The auto-compaction policy for this tracker. */
  getAutoCompactThreshold(): TAutoCompactThreshold {
    return this.autoCompactThreshold;
  }

  /** Update the auto-compaction policy for this tracker. */
  setAutoCompactThreshold(autoCompactThreshold: TAutoCompactThreshold): void {
    this.autoCompactThreshold = normalizeAutoCompactThreshold(autoCompactThreshold);
  }

  /**
   * Estimate token usage from conversation history.
   *
   * Uses the shared core estimator (`estimateContextTokensFromMessages`) so session display,
   * /context, auto-compact, and core execution guards reason about the same effective token state.
   * That estimator prefers the provider's actual reported token count (which includes the system
   * prompt and tool schemas) over a raw serialized-history char heuristic, falling back to the
   * serialized estimate only when no provider usage is present on the latest message.
   */
  updateFromHistory(history: TUniversalMessage[]): void {
    this.contextUsedTokens = estimateContextTokensFromMessages(history).usedTokens;
  }

  /** Reset token tracking */
  reset(): void {
    this.contextUsedTokens = 0;
  }
}

function normalizeAutoCompactThreshold(
  autoCompactThreshold: TAutoCompactThreshold | undefined,
): TAutoCompactThreshold {
  if (autoCompactThreshold === undefined) {
    return AUTO_COMPACT_THRESHOLD;
  }
  if (autoCompactThreshold === false) {
    return false;
  }
  if (
    !Number.isFinite(autoCompactThreshold) ||
    autoCompactThreshold <= 0 ||
    autoCompactThreshold > 1
  ) {
    throw new RangeError('autoCompactThreshold must be a number greater than 0 and at most 1.');
  }
  return autoCompactThreshold;
}
