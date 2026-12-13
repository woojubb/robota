import { isAssistantMessage } from '@robota-sdk/agent-core';

import { createStreamTextMessage, createStreamToolCallMessage } from './message-factory';
import { GemmaReasoningProjector } from './reasoning-projector';
import { createGemmaToolCallProjector } from './tool-call-projector';

import type { IOpenAICompatibleToolCallTextProjector } from '../openai-compatible/index.js';
import type { IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

export interface IGemmaStreamProjectionState {
  reasoningProjector: GemmaReasoningProjector;
  toolCallProjector?: IOpenAICompatibleToolCallTextProjector;
}

export function createGemmaStreamProjectionState(
  tools: readonly IToolSchema[] | undefined,
): IGemmaStreamProjectionState {
  return {
    reasoningProjector: new GemmaReasoningProjector(),
    ...(tools && { toolCallProjector: createGemmaToolCallProjector(tools) }),
  };
}

export function projectGemmaStreamChunk(
  chunk: OpenAI.Chat.ChatCompletionChunk,
  parsed: TUniversalMessage | null,
  state: IGemmaStreamProjectionState,
): TUniversalMessage[] {
  const choice = chunk.choices?.[0];
  if (!choice) {
    return [];
  }

  if (parsed && isAssistantMessage(parsed) && parsed.toolCalls?.length) {
    return [parsed];
  }

  return projectGemmaTextDelta(choice.delta.content || '', choice.finish_reason, state);
}

export function flushGemmaStreamProjection(
  state: IGemmaStreamProjectionState,
): TUniversalMessage[] {
  const messages = projectGemmaTextDelta('', null, state, true);
  const flushedContent = state.reasoningProjector.flush();
  if (flushedContent.length > 0) {
    messages.push(createStreamTextMessage(flushedContent, null));
  }
  return messages;
}

function projectGemmaTextDelta(
  rawContent: string,
  finishReason: OpenAI.Chat.ChatCompletionChunk.Choice['finish_reason'],
  state: IGemmaStreamProjectionState,
  flushToolProjector = false,
): TUniversalMessage[] {
  const toolProjection = flushToolProjector
    ? state.toolCallProjector?.flush()
    : state.toolCallProjector?.project(rawContent);
  const messages: TUniversalMessage[] = [];

  if (toolProjection?.toolCalls.length) {
    messages.push(createStreamToolCallMessage(toolProjection.toolCalls, finishReason));
  }

  const contentAfterToolProjection = toolProjection?.visibleText ?? rawContent;
  const visibleContent = state.reasoningProjector.project(contentAfterToolProjection);
  if (visibleContent.length > 0) {
    messages.push(createStreamTextMessage(visibleContent, finishReason));
  }

  return messages;
}
