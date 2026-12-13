import { projectGemmaReasoningText } from './reasoning-projector';

import type { TUniversalMessage } from '@robota-sdk/agent-core';

/**
 * A parsed response whose reasoning text is removed from the reply. `rawContent` is what the wire
 * carried, kept on the reply when reasoning was removed.
 */
export function projectGemmaCompletedReply(
  parsed: TUniversalMessage,
  rawContent: string,
): TUniversalMessage {
  const projection = projectGemmaReasoningText(parsed.content ?? '');

  return withGemmaProjectionMetadata(
    {
      ...parsed,
      content: projection.visibleText,
    },
    rawContent,
    projection.removedReasoning,
  );
}

export function withGemmaProjectionMetadata(
  message: TUniversalMessage,
  rawContent: string,
  removedReasoning: boolean,
): TUniversalMessage {
  if (!removedReasoning) {
    return message;
  }

  return {
    ...message,
    metadata: {
      ...(message.metadata ?? {}),
      gemmaReasoningFiltered: true,
      gemmaRawContent: rawContent,
    },
  };
}
