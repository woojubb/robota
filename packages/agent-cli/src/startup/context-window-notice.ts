import {
  createSystemMessage,
  messageToHistoryEntry,
  resolveContextWindow,
} from '@robota-sdk/agent-core';

import type { IHistoryEntry, TExecutionProvider } from '@robota-sdk/agent-core';

/**
 * The one startup notice for a model whose context window nothing states: the provider declares none
 * for it and the profile has not stated one. Without a window usage is shown without a maximum and
 * nothing that depends on it runs, so the person is told which profile key states it.
 */
export function contextWindowNotice(
  provider: TExecutionProvider,
  model: string,
): string | undefined {
  if (resolveContextWindow(undefined, provider, model) !== undefined) return undefined;
  return `No context window is known for ${model}: usage is shown without a maximum and the conversation is never compacted automatically. State it in the provider profile as options.models["${model}"].contextWindow.`;
}

/**
 * Delivers the startup notices into the TUI's own transcript, once, on the first live channel.
 *
 * A line written to the terminal before the TUI renders lands ahead of the screen-reader mode
 * announcement, which a screen-reader user needs as the first thing they hear. The channel is the
 * TUI's own notice surface and appears after it; a session switch builds a later channel and does
 * not repeat the lines.
 */
export function createStartupNoticeDelivery(
  messages: readonly string[],
): (channel: { readonly stateManager: { addEntry(entry: IHistoryEntry): void } }) => void {
  let pending = messages;
  return (channel) => {
    for (const message of pending)
      channel.stateManager.addEntry(messageToHistoryEntry(createSystemMessage(message)));
    pending = [];
  };
}
