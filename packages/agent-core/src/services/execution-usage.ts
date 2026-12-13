import { readTokenUsageFromMessage } from '../context/token-usage';
import { chatEntryToMessage, isChatEntry } from '../interfaces/messages';
import { randomId } from '../utils/random-id';
import { verifiedProviderCallUsage } from './provider-call-usage';

import type { TProviderUsageProvenance } from './provider-call-usage';
import type {
  IHistoryEntry,
  TUniversalMessage,
  TUniversalMessageMetadata,
} from '../interfaces/messages';
import type { ITokenUsage, ITokenUsageWithPromptCache } from '../interfaces/provider';

/**
 * Aggregate token totals over a whole session/sub-session history.
 *
 * Alias of the usage-triple SSOT ({@link ITokenUsage}) — the aggregate shape is the
 * same triple by definition, so it is derived rather than re-declared.
 */
export type ISessionUsageTotals = ITokenUsage;

/**
 * Sum the token usage the provider reported on the assistant messages of `messages`.
 *
 * `promptTokens` sums each message's input tokens, `completionTokens` its output tokens, and
 * `totalTokens` is their sum — which can differ from the totals providers reported (a thinking
 * model's total also counts thought tokens). `cacheReadTokens` and `cacheWriteTokens` — the parts of
 * `promptTokens` served from and written to the provider's prompt cache — are each present only when
 * at least one message reported them, and are lower bounds when only some did. Returns undefined when no assistant message reported usage.
 *
 * One run's usage (every provider call it made, tool rounds and a forced summary included):
 *
 * ```ts
 * const before = agent.getHistory().length;
 * await agent.run(prompt);
 * const usage = sumMessagesUsage(agent.getHistory().slice(before));
 * ```
 */
export function sumMessagesUsage(
  messages: readonly TUniversalMessage[],
): ITokenUsageWithPromptCache | undefined {
  let promptTokens = 0;
  let completionTokens = 0;
  let cacheReadTokens: number | undefined;
  let cacheWriteTokens: number | undefined;
  let found = false;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const usage = collectAssistantUsageMetadata(message);
    if (!usage) continue;
    found = true;
    promptTokens += usage.inputTokens;
    completionTokens += usage.outputTokens;
    if (usage.cacheReadTokens !== undefined) {
      cacheReadTokens = (cacheReadTokens ?? 0) + usage.cacheReadTokens;
    }
    if (usage.cacheWriteTokens !== undefined) {
      cacheWriteTokens = (cacheWriteTokens ?? 0) + usage.cacheWriteTokens;
    }
  }
  if (!found) return undefined;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ...(cacheReadTokens !== undefined && { cacheReadTokens }),
    ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
  };
}

/**
 * Sum assistant token usage across a history timeline — used to capture a
 * subagent / background task's total usage so it can be attributed to its source in the parent log.
 * Returns undefined when no usage was reported (so callers can skip recording an empty entry).
 *
 * The result is exactly the usage triple: it is persisted as a background task's usage, whose record
 * declares no other key. Use {@link sumMessagesUsage} for the prompt-cache read and write as well.
 */
export function sumHistoryUsage(
  history: readonly IHistoryEntry[],
): ISessionUsageTotals | undefined {
  const messages = history
    .filter((entry) => isChatEntry(entry) && entry.data !== undefined)
    .map(chatEntryToMessage);
  const totals = sumMessagesUsage(messages);
  if (!totals) return undefined;
  return {
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    totalTokens: totals.totalTokens,
  };
}

export interface IAssistantUsageMetadata {
  inputTokens: number;
  outputTokens: number;
  /** The part of `inputTokens` served from the provider's prompt cache, when it was reported. */
  cacheReadTokens?: number;
  /** The part of `inputTokens` written into the provider's prompt cache, when it was reported. */
  cacheWriteTokens?: number;
  usage: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
}

export function createUsageObservationId(): string {
  return randomId();
}

export function collectAssistantUsageMetadata(
  message: TUniversalMessage,
): IAssistantUsageMetadata | undefined {
  const usage = readTokenUsageFromMessage(message);
  if (!usage) return undefined;

  const totalTokens = usage.totalTokens ?? usage.inputTokens + usage.outputTokens;
  const cacheRead = {
    ...(usage.cacheReadTokens !== undefined && { cacheReadTokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens !== undefined && { cacheWriteTokens: usage.cacheWriteTokens }),
  };
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...cacheRead,
    usage: {
      totalTokens,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...cacheRead,
    },
  };
}

/** The usage fields an assistant commit records beside its other metadata. */
export interface ICommittedUsageMetadata extends Partial<IAssistantUsageMetadata> {
  /** Always `inputTokens + outputTokens` — the context estimate reads it as the call's size. */
  totalTokens?: number;
  usageProvenance: TProviderUsageProvenance;
}

/**
 * The usage every assistant commit (a tool round's reply, the forced summary) records for the
 * provider response it commits — one rule, so no commit path keeps usage another would drop.
 *
 * Reported input and output counts are always recorded, and the top-level `totalTokens` is their
 * sum, never the provider's own total: the context estimate prefers it, and a provider total can be
 * missing (a surface that omits it) or larger than the parts (a thinking model's thought tokens), so
 * trusting it would zero or inflate the estimate. `usageProvenance` is `complete` only when the
 * adapter attested a consistent triple ({@link verifiedProviderCallUsage}); counts recorded without
 * that attestation — an omitted total, or a total that disagrees with its parts — are `partial`.
 */
export function collectCommittedUsageMetadata(message: TUniversalMessage): ICommittedUsageMetadata {
  const provenance = verifiedProviderCallUsage(message).provenance;
  const usage = collectAssistantUsageMetadata(message);
  if (!usage) return { usageProvenance: provenance };
  return {
    ...usage,
    totalTokens: usage.inputTokens + usage.outputTokens,
    usageProvenance: provenance === 'complete' ? 'complete' : 'partial',
  };
}

/**
 * The metadata a model-step response carries for the usage its provider reported. A managed
 * provider reports each native request's usage as a host event instead; recording that report in
 * this shape on the message the request produced lets {@link collectCommittedUsageMetadata} commit
 * it by the same rule.
 */
export function providerUsageMetadata(
  usage: ITokenUsageWithPromptCache,
): TUniversalMessageMetadata {
  return {
    inputTokens: usage.promptTokens,
    outputTokens: usage.completionTokens,
    ...(usage.cacheReadTokens !== undefined && { cacheReadTokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens !== undefined && { cacheWriteTokens: usage.cacheWriteTokens }),
    usageProvenance: 'complete',
  };
}
