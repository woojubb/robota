import type { IProviderCallStatement } from '@robota-sdk/agent-core';

import type Anthropic from '@anthropic-ai/sdk';
import type { IAnthropicUsage } from './types/api-types';

/** The token counts agent-core records for one provider call. */
export interface IAnthropicUsageCounts {
  /** The whole prompt, including the parts served from and written to the prompt cache. */
  inputTokens: number;
  outputTokens: number;
  /** The part of `inputTokens` served from the prompt cache; present only when the API reported it. */
  cacheReadTokens?: number;
  /** The part of `inputTokens` written into the prompt cache; present only when the API reported it. */
  cacheWriteTokens?: number;
}

/**
 * Count one call's usage the way agent-core records it.
 *
 * The API reports `input_tokens` as the uncached remainder of the prompt and the cache read and
 * cache write beside it, while the recorded input is the whole prompt with the cache read and write
 * subsets of it. Adding the parts back keeps the recorded prompt size and the cache read consistent, so a
 * prompt that starts hitting the cache does not look as small as its uncached tail.
 */
export function countAnthropicUsage(usage: IAnthropicUsage): IAnthropicUsageCounts {
  const cacheRead = reportedCount(usage.cache_read_input_tokens);
  const cacheWrite = reportedCount(usage.cache_creation_input_tokens);
  return {
    inputTokens: usage.input_tokens + (cacheRead ?? 0) + (cacheWrite ?? 0),
    outputTokens: usage.output_tokens,
    ...(cacheRead !== undefined && { cacheReadTokens: cacheRead }),
    ...(cacheWrite !== undefined && { cacheWriteTokens: cacheWrite }),
  };
}

/** A count the API reported; an omitted or null field is not a zero. */
function reportedCount(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The usage one statement carries. */
export type TStatedUsage = NonNullable<IProviderCallStatement['usage']>;

/**
 * Follows one streamed call's usage events. The wire carries the counts only; the statement's total
 * is the prompt plus the completion, the one place this adapter computes a total.
 */
export class AnthropicUsageTracker {
  private usage: IAnthropicUsage = { input_tokens: 0, output_tokens: 0 };
  private sawStart = false;
  private sawEnd = false;
  /** The stop reason the closing event gave, when it gave one. */
  stopReason: string | null = null;

  /** The model the opening event named, when it named one. */
  model = '';

  observe(event: Anthropic.MessageStreamEvent): void {
    if (event.type === 'message_start') {
      // Copy: the raw event is also reported, and later updates must not mutate it.
      this.usage = { ...event.message.usage };
      this.sawStart = true;
      this.model = event.message.model;
    } else if (event.type === 'message_delta') {
      if (event.usage) {
        // The delta's counts are cumulative and supersede the start's, so keep the larger.
        this.usage.output_tokens = event.usage.output_tokens;
        this.usage.input_tokens =
          largerCount(this.usage.input_tokens, event.usage.input_tokens) ?? 0;
        const cacheCreation = largerCount(
          this.usage.cache_creation_input_tokens,
          event.usage.cache_creation_input_tokens,
        );
        if (cacheCreation !== undefined) this.usage.cache_creation_input_tokens = cacheCreation;
        const cacheRead = largerCount(
          this.usage.cache_read_input_tokens,
          event.usage.cache_read_input_tokens,
        );
        if (cacheRead !== undefined) this.usage.cache_read_input_tokens = cacheRead;
        const searches = largerCount(
          this.usage.server_tool_use?.web_search_requests,
          event.usage.server_tool_use?.web_search_requests,
        );
        if (searches !== undefined) {
          this.usage.server_tool_use = { web_search_requests: searches };
        }
        this.sawEnd = true;
      }
      this.stopReason = event.delta.stop_reason;
    }
  }

  /** The billable non-token units the stream showed: web searches the call made (web fetch is free). */
  units(): Readonly<Record<string, number>> {
    const searches = reportedCount(this.usage.server_tool_use?.web_search_requests);
    return searches === undefined ? {} : { webSearch: searches };
  }

  /** What the stream showed: no usage key when it showed none; incomplete when it was cut short or missed an event. */
  stated(aborted: boolean): TStatedUsage | undefined {
    if (!this.sawStart && !this.sawEnd) return undefined;
    const counts = countAnthropicUsage(this.usage);
    const incomplete = aborted || !(this.sawStart && this.sawEnd && this.stopReason);
    return {
      promptTokens: counts.inputTokens,
      completionTokens: counts.outputTokens,
      totalTokens: counts.inputTokens + counts.outputTokens,
      ...(counts.cacheReadTokens !== undefined && { cacheReadTokens: counts.cacheReadTokens }),
      ...(counts.cacheWriteTokens !== undefined && { cacheWriteTokens: counts.cacheWriteTokens }),
      ...(incomplete && { incomplete: true as const }),
    };
  }
}

/** The larger of the start and delta counts; a count the delta omits or nulls keeps the start's. */
function largerCount(
  start: number | null | undefined,
  delta: number | null | undefined,
): number | undefined {
  const startCount = reportedCount(start);
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return startCount;
  return startCount === undefined ? delta : Math.max(startCount, delta);
}
