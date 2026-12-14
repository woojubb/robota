import type { IContextWindowState } from '@robota-sdk/agent-core';

/** The used tokens against the window when one is known, else the used tokens alone. */
export function formatContextUsage(state: IContextWindowState): string {
  const used = state.usedTokens.toLocaleString();
  if (state.maxTokens === undefined || state.usedPercentage === undefined) {
    return `${used} tokens`;
  }
  return `${used} / ${state.maxTokens.toLocaleString()} tokens (${Math.round(state.usedPercentage)}%)`;
}

/** How a compaction moved the context: percentages when a window is known, else used tokens. */
export function formatContextChange(
  before: IContextWindowState,
  after: IContextWindowState,
): string {
  if (before.usedPercentage === undefined || after.usedPercentage === undefined) {
    return `${before.usedTokens.toLocaleString()} → ${after.usedTokens.toLocaleString()} tokens`;
  }
  return `${Math.round(before.usedPercentage)}% → ${Math.round(after.usedPercentage)}%`;
}
