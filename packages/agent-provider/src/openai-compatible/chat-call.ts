import { toProviderError } from '@robota-sdk/agent-core';

import { streamWithAbort } from './abortable-stream';
import { observeProviderNativeRawPayloadStream } from './native-payload-observer';
import {
  awaitWithProviderRequestId,
  readOpenAICompatibleRequestId,
  withProviderRequestId,
} from './request-id';
import { openAICompatibleRequestOptions } from './request-options';
import { OpenAICompatibleResponseParser } from './response-parser';
import { assembleOpenAICompatibleStream } from './stream-assembler';

import type { TSharedOpenAICompatibleRequestParams } from './request-builder';
import type {
  IChatOptions,
  ILogger,
  TTextDeltaCallback,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/** One Chat Completions call: everything the shared call needs and nothing a vendor decides. */
export interface IOpenAICompatibleChatCall {
  readonly client: OpenAI;
  /** Provider id on errors and raw-payload events. */
  readonly provider: string;
  /** The provider's spelling in failure text. */
  readonly label: string;
  /** The body as built; the call adds only `stream` and, with `streamUsage`, `stream_options`. */
  readonly request: TSharedOpenAICompatibleRequestParams & Record<string, unknown>;
  readonly streamUsage?: boolean;
  readonly chatOptions: IChatOptions | undefined;
  /** Instance-level text callback, used when the call carries none. */
  readonly onTextDelta?: TTextDeltaCallback;
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly logger?: ILogger;
}

const API_SURFACE = 'chat-completions';

/**
 * One reply. A call that carries a text-delta callback is streamed and assembled; any other is a
 * single response. Order: raw request event, one `create()`, response facts, then each payload goes
 * to the raw-payload observer before the parser or assembler sees it.
 */
export async function completeOpenAICompatibleChat(
  call: IOpenAICompatibleChatCall,
): Promise<TUniversalMessage> {
  const onTextDelta = call.chatOptions?.onTextDelta ?? call.onTextDelta;
  const streamed = onTextDelta !== undefined;
  try {
    if (streamed) {
      const { stream, providerRequestId } = await openStream(call);
      const assembled = await assembleOpenAICompatibleStream({
        stream: observe(call, stream),
        onTextDelta,
        signal: call.chatOptions?.signal,
      });
      return withProviderRequestId(assembled, providerRequestId);
    }

    emitRaw(call, 'request', call.request);
    const { data: response, providerRequestId } = await awaitWithProviderRequestId(
      create<OpenAI.Chat.ChatCompletion>(call, call.request),
    );
    emitRaw(call, 'response', response);
    const parsed = new OpenAICompatibleResponseParser({ logger: call.logger }).parseResponse(
      response,
    );
    return withModel(
      withProviderRequestId(parsed, providerRequestId ?? readOpenAICompatibleRequestId(response)),
      response.model,
    );
  } catch (error) {
    throw toProviderError(
      error,
      call.provider,
      `${call.label} ${streamed ? 'stream' : 'chat'} failed`,
    );
  }
}

/** The reply as parsed frames, as they arrive. An abort ends the stream. */
export async function* streamOpenAICompatibleChat(
  call: IOpenAICompatibleChatCall,
): AsyncIterable<TUniversalMessage> {
  try {
    const parser = new OpenAICompatibleResponseParser({ logger: call.logger });
    const { stream, providerRequestId } = await openStream(call);
    for await (const chunk of streamWithAbort(observe(call, stream), call.chatOptions?.signal)) {
      const message = parser.parseStreamingChunk(chunk);
      if (message) yield withProviderRequestId(message, providerRequestId);
    }
  } catch (error) {
    throw toProviderError(error, call.provider, `${call.label} stream failed`);
  }
}

async function openStream(call: IOpenAICompatibleChatCall): Promise<{
  stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>;
  providerRequestId?: string;
}> {
  const body = {
    ...call.request,
    stream: true,
    ...(call.streamUsage && { stream_options: { include_usage: true } }),
  };
  emitRaw(call, 'request', body);
  const { data, providerRequestId } = await awaitWithProviderRequestId(
    create<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>(call, body),
  );
  return { stream: data, ...(providerRequestId !== undefined && { providerRequestId }) };
}

function create<T>(
  call: IOpenAICompatibleChatCall,
  body: Record<string, unknown>,
): PromiseLike<T> & { withResponse?: () => Promise<{ data: T; request_id?: string | null }> } {
  const requestOptions = openAICompatibleRequestOptions(
    call.chatOptions?.signal,
    call.requestHeaders,
  );
  const params = body as unknown as OpenAI.Chat.ChatCompletionCreateParams;
  return (
    requestOptions
      ? call.client.chat.completions.create(params, requestOptions)
      : call.client.chat.completions.create(params)
  ) as never;
}

function observe(
  call: IOpenAICompatibleChatCall,
  stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
  return observeProviderNativeRawPayloadStream(stream, {
    provider: call.provider,
    apiSurface: API_SURFACE,
    onProviderNativeRawPayload: call.chatOptions?.onProviderNativeRawPayload,
  });
}

function emitRaw(
  call: IOpenAICompatibleChatCall,
  payloadKind: 'request' | 'response',
  payload: object,
): void {
  call.chatOptions?.onProviderNativeRawPayload?.({
    provider: call.provider,
    apiSurface: API_SURFACE,
    payloadKind,
    payload,
  });
}

/** The model that answered, named on the reply the way a streamed reply already names it. */
function withModel(message: TUniversalMessage, model: unknown): TUniversalMessage {
  if (typeof model !== 'string' || model.length === 0) return message;
  return { ...message, metadata: { ...message.metadata, model } };
}
