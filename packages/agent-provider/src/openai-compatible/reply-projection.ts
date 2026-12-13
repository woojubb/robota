import type {
  IOpenAICompatibleToolCallTextProjector,
  TOpenAICompatibleTextProjector,
} from './types';
import type { IToolSchema, ILogger, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/** What one call offers a projection when it begins. */
export interface IOpenAICompatibleReplyProjectionCall {
  readonly tools?: readonly IToolSchema[];
  readonly logger?: ILogger;
  /** Reports reasoning text a projection removes from a streamed reply, before the reply text of the same chunk. */
  readonly onThinkingDelta?: (text: string) => void;
}

/**
 * A provider's own reading of reply text: servers that return reasoning or tool calls as text forms
 * have them projected into proper messages. It runs after the charge and raw-payload observers, so
 * they still see the wire frame, and it never changes token usage or the provider request id.
 */
export interface IOpenAICompatibleReplyProjection {
  /** One projector per call; it holds that call's projection state. */
  begin(call: IOpenAICompatibleReplyProjectionCall): IOpenAICompatibleReplyProjector;
}

export interface IOpenAICompatibleReplyProjector {
  /** Reads text-form tool calls while a response is parsed or a stream is assembled. */
  readonly toolCallTextProjector?: IOpenAICompatibleToolCallTextProjector;
  /** Projects each text delta of an assembled stream; `textProjectorFlush` releases what it held. */
  readonly textProjector?: TOpenAICompatibleTextProjector;
  readonly textProjectorFlush?: () => string;
  /** The parsed message of one response. */
  projectReply(parsed: TUniversalMessage, response: OpenAI.Chat.ChatCompletion): TUniversalMessage;
  /** The message assembled from a whole stream. */
  projectAssembled(assembled: TUniversalMessage): TUniversalMessage;
  /** The frames one streamed chunk yields; `parsed` is the chunk as the shared parser reads it. */
  projectFrame(
    chunk: OpenAI.Chat.ChatCompletionChunk,
    parsed: TUniversalMessage | null,
  ): TUniversalMessage[];
  /** What the projection held back when the stream ended. */
  flushFrames(): TUniversalMessage[];
}
