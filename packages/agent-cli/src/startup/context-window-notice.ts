import { resolveContextWindow } from '@robota-sdk/agent-core';

import type { TExecutionProvider } from '@robota-sdk/agent-core';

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
