import { formatTokenCount, readCostTotal } from '@robota-sdk/agent-core';
import { Box } from 'ink';
import React from 'react';

import { Text } from './SafeText.js';
import { usePalette } from './theme/index.js';

import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type {
  IUsageObservation,
  IUsageSnapshot,
  TUsageCost,
} from '@robota-sdk/agent-interface/analytics';

const TOKEN_COMPACT_THRESHOLD = 1000;

/**
 * The usage line of one usage observation: a turn's, or a child run's. A call the session made
 * beside its turns (a title, advice) is part of the turn's spend and has no line of its own.
 */
export default function UsageSummaryEntry({ entry }: { entry: IHistoryEntry }): React.ReactElement {
  const palette = usePalette();
  const observation = entry.data as Partial<IUsageObservation> | undefined;
  const usage = observation?.usage;
  if (!usage || observation?.source?.scope === 'side') return <></>;
  const prompt = usage.promptTokens !== undefined ? formatUsageTokenCount(usage.promptTokens) : '?';
  const completion =
    usage.completionTokens !== undefined ? formatUsageTokenCount(usage.completionTokens) : '?';
  const total = formatUsageTokenCount(usage.totalTokens);
  // Usage another unit spent (a background task) is named, and has no context window of the main
  // thread to report.
  const source =
    observation.source !== undefined && observation.source.scope !== 'main'
      ? observation.source
      : undefined;
  const sourceLabel = source ? (source.label ?? source.id ?? source.scope) : undefined;
  const context = source ? '' : ` · Context ${formatContext(usage)}`;
  const costLabel = formatCostStatus(readCostTotal(usage.cost));

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box>
        <Text color={palette.text.emphasis} bold>
          {sourceLabel ? `Usage (${sourceLabel}):` : 'Usage:'}{' '}
        </Text>
        <Text dimColor>
          {usage.kind} {total} tokens (in {prompt} / out {completion}){context} · {costLabel}
        </Text>
      </Box>
    </Box>
  );
}

/** The status of a turn's cost, and how many of its parts were left out of it. */
function formatCostStatus(cost: TUsageCost): string {
  const unpriced = cost.unpriced === undefined ? '' : ` (${cost.unpriced} unpriced)`;
  return `cost ${cost.status}${unpriced}`;
}

function formatUsageTokenCount(tokens: number): string {
  return tokens < TOKEN_COMPACT_THRESHOLD ? tokens.toLocaleString() : formatTokenCount(tokens);
}

function formatContext(usage: IUsageSnapshot): string {
  if (usage.contextMaxTokens === undefined || usage.contextUsedPercentage === undefined) {
    return `${formatUsageTokenCount(usage.contextUsedTokens)} tokens`;
  }
  return `${Math.round(usage.contextUsedPercentage)}% (${formatTokenCount(
    usage.contextUsedTokens,
  )}/${formatTokenCount(usage.contextMaxTokens)})`;
}
