import { readCallUsage } from '../context/call-cost';
import { readTokenUsageFromMessage } from '../context/token-usage';
import { chatEntryToMessage, isChatEntry } from '../interfaces/messages';
import { randomId } from '../utils/random-id';

import type { IHistoryEntry, TUniversalMessage } from '../interfaces/messages';
import type { ITokenUsage, ITokenUsageWithPromptCache } from '../interfaces/token-usage';
import type { TProviderCallUsage } from '../interfaces/provider-settlement';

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

/**
 * Every metadata key a reply can carry usage under. The one list: {@link withCommittedUsage} removes
 * these from what an adapter left on its reply and writes the canonical ones, {@link
 * readCommittedUsage} reads them, and the text-response cache and the managed-frame check refuse or
 * accept a reply by the same keys.
 */
export const COMMITTED_USAGE_KEYS = [
  'inputTokens',
  'outputTokens',
  'promptTokens',
  'completionTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'usageProvenance',
  'usage',
] as const;

const COMMITTED_USAGE_KEY_SET: ReadonlySet<string> = new Set(COMMITTED_USAGE_KEYS);

/** Whether a metadata key is one of {@link COMMITTED_USAGE_KEYS}. */
export function isCommittedUsageKey(key: string): boolean {
  return COMMITTED_USAGE_KEY_SET.has(key);
}

/** The usage fields an assistant commit records beside its other metadata. */
export interface ICommittedUsageMetadata extends Partial<IAssistantUsageMetadata> {
  /** Always `inputTokens + outputTokens` — the context estimate reads it as the call's size. */
  totalTokens?: number;
  usageProvenance: TProviderCallUsage['provenance'];
}

/**
 * The usage every assistant commit (a tool round's reply, the forced summary) records for the
 * provider response it commits — one rule, so no commit path keeps usage another would drop.
 *
 * Reported input and output counts are always recorded, and the top-level `totalTokens` is their
 * sum, never the provider's own total: the context estimate prefers it, and a provider total can be
 * missing or larger than the parts, so trusting it would zero or inflate the estimate.
 * `usageProvenance` is the call's own: `complete` only for a consistent triple the adapter stated.
 */
export function committedUsageMetadata(usage: TProviderCallUsage): ICommittedUsageMetadata {
  if (usage.provenance === 'absent') return { usageProvenance: 'absent' };
  const { promptTokens, completionTokens } = usage;
  if (promptTokens === undefined || completionTokens === undefined) {
    return { usageProvenance: usage.provenance };
  }
  const read = usage.cacheReadTokens;
  const write = usage.cacheWriteTokens;
  // Cache reads and writes are parts of the prompt; a count that cannot be one is not recorded.
  const fits = (read ?? 0) + (write ?? 0) <= promptTokens;
  const cache = {
    ...(fits && read !== undefined && { cacheReadTokens: read }),
    ...(fits && write !== undefined && { cacheWriteTokens: write }),
  };
  const totalTokens = promptTokens + completionTokens;
  return {
    inputTokens: promptTokens,
    outputTokens: completionTokens,
    ...cache,
    usage: { totalTokens, inputTokens: promptTokens, outputTokens: completionTokens, ...cache },
    totalTokens,
    usageProvenance: usage.provenance,
  };
}

/**
 * The reply as it is journaled, announced and committed: a new object that carries the canonical
 * usage metadata for `usage` and none of the usage keys an adapter left on its own reply. The
 * adapter's object is never mutated. A call with no usage carries no usage keys at all.
 */
export function withCommittedUsage<T extends TUniversalMessage>(
  reply: T,
  usage: TProviderCallUsage,
): T {
  const { usage: _adapterUsage, ...rest } = reply as T & { usage?: unknown };
  void _adapterUsage;
  const kept = Object.fromEntries(
    Object.entries(reply.metadata ?? {}).filter(([key]) => !isCommittedUsageKey(key)),
  );
  const written = usage.provenance === 'absent' ? {} : committedUsageMetadata(usage);
  const metadata = { ...kept, ...written };
  const hasMetadata = Object.keys(metadata).length > 0 || reply.metadata !== undefined;
  return { ...rest, ...(hasMetadata && { metadata }) } as T;
}

/** The usage the engine recorded on a reply or a committed message. */
export function readCommittedUsage(message: TUniversalMessage): TProviderCallUsage {
  const metadata = message.metadata;
  const provenance = metadata?.['usageProvenance'];
  if (metadata === undefined || (provenance !== 'complete' && provenance !== 'partial')) {
    return { provenance: 'absent' };
  }
  const count = (key: string): unknown => metadata[key];
  const prompt = count('inputTokens');
  const completion = count('outputTokens');
  const counts = {
    promptTokens: prompt,
    completionTokens: completion,
    cacheReadTokens: count('cacheReadTokens'),
    cacheWriteTokens: count('cacheWriteTokens'),
  };
  // The committed total is always the sum, so only a `complete` marker lets the counts read as such.
  return readCallUsage({
    ...counts,
    ...(provenance === 'complete' &&
      typeof prompt === 'number' &&
      typeof completion === 'number' && { totalTokens: prompt + completion }),
  });
}
