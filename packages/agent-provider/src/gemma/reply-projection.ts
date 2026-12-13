import { projectGemmaCompletedReply, withGemmaProjectionMetadata } from './provider-projection';
import { GemmaReasoningProjector } from './reasoning-projector';
import {
  createGemmaStreamProjectionState,
  flushGemmaStreamProjection,
  projectGemmaStreamChunk,
} from './streaming-projection';
import { createGemmaToolCallProjector } from './tool-call-projector';

import type {
  IOpenAICompatibleReplyProjection,
  IOpenAICompatibleReplyProjectionCall,
  IOpenAICompatibleReplyProjector,
  IOpenAICompatibleToolCallTextProjector,
} from '../openai-compatible/index.js';
import type { TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/** Gemma's local servers return reasoning and tool calls as text; this projects them into messages. */
export const GEMMA_REPLY_PROJECTION: IOpenAICompatibleReplyProjection = {
  begin: (call) => new GemmaReplyProjector(call),
};

class GemmaReplyProjector implements IOpenAICompatibleReplyProjector {
  readonly toolCallTextProjector: IOpenAICompatibleToolCallTextProjector | undefined;
  private readonly reasoning = new GemmaReasoningProjector();
  private readonly frames;

  constructor(private readonly call: IOpenAICompatibleReplyProjectionCall) {
    this.toolCallTextProjector = createGemmaToolCallProjector(call.tools);
    this.frames = createGemmaStreamProjectionState(call.tools);
  }

  /** The reasoning removed from reply text is reported before the reply text of the same chunk. */
  readonly textProjector = (text: string): string => {
    const visible = this.reasoning.project(text);
    this.reportThinking();
    return visible;
  };

  readonly textProjectorFlush = (): string => {
    const visible = this.reasoning.flush();
    this.reportThinking();
    return visible;
  };

  projectReply(parsed: TUniversalMessage, response: OpenAI.Chat.ChatCompletion): TUniversalMessage {
    return projectGemmaCompletedReply(parsed, response.choices?.[0]?.message.content || '');
  }

  projectAssembled(assembled: TUniversalMessage): TUniversalMessage {
    return withGemmaProjectionMetadata(
      assembled,
      this.reasoning.rawText,
      this.reasoning.removedReasoning,
    );
  }

  projectFrame(
    chunk: OpenAI.Chat.ChatCompletionChunk,
    parsed: TUniversalMessage | null,
  ): TUniversalMessage[] {
    return projectGemmaStreamChunk(chunk, parsed, this.frames);
  }

  flushFrames(): TUniversalMessage[] {
    return flushGemmaStreamProjection(this.frames);
  }

  private reportThinking(): void {
    const reasoning = this.reasoning.takeReasoning();
    if (reasoning.length > 0) this.call.onThinkingDelta?.(reasoning);
  }
}
