import { announceAppend } from './execution-event-helpers';
import { estimateContextTokensFromMessages } from '../context/estimation';

import type { IExecutionContext, IExecutionRoundState } from './execution-types';
import type { TAgentExecutionConfig as IAgentConfig } from '../interfaces/agent';
import type { TUniversalMessage } from '../interfaces/messages';
import type { ConversationStore } from '../managers/conversation-history-manager';
import type { ILogger } from '../utils/logger';

export const CONTEXT_HARD_BLOCK_THRESHOLD = 0.95;

/**
 * Product-neutral default remediation hint for the hard-capacity notice. This zero-dependency
 * core layer must not emit product vocabulary (e.g. slash commands); a surface tier that has a
 * concrete remediation command injects its own hint via `IAgentConfig.contextCapacityHint`.
 */
export const DEFAULT_CONTEXT_CAPACITY_HINT =
  'Reduce the conversation history (for example, compact or summarize it) and retry.';

export interface IContextCapacityDecision {
  readonly shouldBlock: boolean;
  readonly estimatedTokens: number;
  readonly contextLimit: number;
  readonly thresholdTokens: number;
  readonly thresholdPercentage: number;
  readonly usedPercentage: number;
  readonly serializedTokens: number;
  readonly providerTokens?: number;
  readonly usageFloorTokens?: number;
}

export function getContextCapacityDecision(
  messages: readonly TUniversalMessage[],
  contextWindow: number,
  usageFloorTokens: number,
): IContextCapacityDecision {
  const estimate = estimateContextTokensFromMessages(messages, { usageFloorTokens });
  const contextLimit = contextWindow;
  const thresholdTokens = contextLimit * CONTEXT_HARD_BLOCK_THRESHOLD;
  const usedPercentage =
    contextLimit > 0 ? Math.round((estimate.usedTokens / contextLimit) * 10_000) / 100 : 100;

  return {
    shouldBlock: estimate.usedTokens > thresholdTokens,
    estimatedTokens: estimate.usedTokens,
    contextLimit,
    thresholdTokens,
    thresholdPercentage: CONTEXT_HARD_BLOCK_THRESHOLD * 100,
    usedPercentage,
    serializedTokens: estimate.serializedTokens,
    ...(estimate.providerTokens !== undefined && { providerTokens: estimate.providerTokens }),
    ...(estimate.usageFloorTokens !== undefined && {
      usageFloorTokens: estimate.usageFloorTokens,
    }),
  };
}

/** Check context capacity; if near limit, add a hard-block message and return true. */
export function handleContextCapacityBlock(
  conversationMessages: readonly TUniversalMessage[],
  config: IAgentConfig,
  roundState: IExecutionRoundState,
  conversationStore: ConversationStore,
  logger: ILogger,
  // The block appends a message, and every append announces itself. Threaded in rather
  // than reached for globally, so this stays a pure function of what it was given — grouped into one
  // argument because three more positionals on a six-positional function is a signature nobody can
  // read at the call site.
  announce: { fullContext: IExecutionContext; executionId: string; conversationId: string },
  // The window the round planned with. Without one nothing is blocked.
  contextWindow: number | undefined,
): boolean {
  if (contextWindow === undefined) return false;
  // The round number was also passed in, alongside the `roundState` it is read from — one value
  // arriving twice is one value that can disagree with itself.
  const currentRound = roundState.currentRound;
  const contextDecision = getContextCapacityDecision(
    conversationMessages,
    contextWindow,
    roundState.cumulativeInputTokens,
  );
  if (!contextDecision.shouldBlock) return false;

  logger.warn('[ROUND] Context hard-capacity prevention before provider call', {
    estimatedTokens: contextDecision.estimatedTokens,
    contextLimit: contextDecision.contextLimit,
    thresholdTokens: contextDecision.thresholdTokens,
    thresholdPercentage: contextDecision.thresholdPercentage,
    serializedTokens: contextDecision.serializedTokens,
    providerTokens: contextDecision.providerTokens ?? 0,
    usageFloorTokens: contextDecision.usageFloorTokens ?? 0,
    round: currentRound,
  });
  const capacityHint = config.contextCapacityHint ?? DEFAULT_CONTEXT_CAPACITY_HINT;
  conversationStore.addAssistantMessage(
    `Context window is near capacity. Cannot process further in this round. Estimated ${contextDecision.estimatedTokens.toLocaleString()} / ${contextDecision.contextLimit.toLocaleString()} tokens (${Math.round(contextDecision.usedPercentage)}%) exceeds the hard-block threshold ${Math.round(contextDecision.thresholdPercentage)}%. ${capacityHint}`,
    [],
    {
      round: currentRound,
      contextOverflow: true,
      estimatedTokens: contextDecision.estimatedTokens,
      contextLimit: contextDecision.contextLimit,
      thresholdTokens: contextDecision.thresholdTokens,
      thresholdPercentage: contextDecision.thresholdPercentage,
      serializedTokens: contextDecision.serializedTokens,
      providerTokens: contextDecision.providerTokens ?? 0,
      usageFloorTokens: contextDecision.usageFloorTokens ?? 0,
      usedPercentage: contextDecision.usedPercentage,
    },
  );
  // The block ENDS the round, and this diagnostic is the only thing the user sees for it.
  // Appending it without a `history_mutation` left a replay of the session log short exactly one
  // message — and the one explaining why the turn stopped.
  announceAppend(
    conversationStore,
    announce.fullContext,
    announce.executionId,
    announce.conversationId,
    { round: currentRound, contextOverflow: true },
  );
  return true;
}
