import { toProviderError } from '@robota-sdk/agent-core';

import { streamWithAbort } from './abortable-stream';
import { readClientBaseUrl } from './call-billing';
import { beginCallSettlement } from './call-settlement';
import { observeProviderNativeRawPayloadStream } from './native-payload-observer';
import { awaitWithProviderRequestId, readOpenAICompatibleRequestId } from './request-id';
import { openAICompatibleRequestOptions } from './request-options';
import { OpenAICompatibleResponseParser } from './response-parser';
import { assembleOpenAICompatibleStream } from './stream-assembler';

import type { IOpenAICompatibleBilling } from './call-billing';
import type { ICallSettlement, TOpenAICompatibleEstimate } from './call-settlement';
import type {
  IOpenAICompatibleReplyProjection,
  IOpenAICompatibleReplyProjector,
} from './reply-projection';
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
  /** Where the provider's own calls are billed; the cost rule of `call-billing.ts` applies to it. */
  readonly billing?: IOpenAICompatibleBilling;
  /**
   * The call's estimated cost, used when `billing` is absent; absent too, the cost is unknown
   * (`no-rate`).
   */
  readonly estimate?: TOpenAICompatibleEstimate;
  /** Rewrites each streamed chunk after the charge and raw-payload observers saw it, before it is parsed. */
  readonly normalizeChunk?: TOpenAICompatibleChunkNormalizer;
  /** Projects the reply after the charge and raw-payload observers; the reply carries no usage or request id. */
  readonly replyProjection?: IOpenAICompatibleReplyProjection;
}

/** A vendor's streamed chunk reshaped to the standard Chat Completions chunk. */
export type TOpenAICompatibleChunkNormalizer = (
  chunk: OpenAI.Chat.ChatCompletionChunk,
) => OpenAI.Chat.ChatCompletionChunk;

const API_SURFACE = 'chat-completions';

/**
 * One reply. A call that carries a text-delta callback is streamed and assembled; any other is a
 * single response. Order: raw request event, one `create()`, response facts, then each payload goes
 * to the charge observer, then the raw-payload observer, then the parser or assembler. The call's
 * one statement is made before the reply is returned; the reply itself carries no usage.
 */
export async function completeOpenAICompatibleChat(
  call: IOpenAICompatibleChatCall,
): Promise<TUniversalMessage> {
  const onTextDelta = call.chatOptions?.onTextDelta ?? call.onTextDelta;
  const streamed = onTextDelta !== undefined;
  const projector = beginProjection(call);
  let settlement: ICallSettlement;
  let reply: TUniversalMessage;
  try {
    if (streamed) {
      const opened = await openStream(call);
      settlement = opened.settlement;
      const assembled = await assembleOpenAICompatibleStream({
        stream: observe(call, opened.stream, settlement),
        onTextDelta,
        signal: call.chatOptions?.signal,
        ...(projector?.textProjector && { textProjector: projector.textProjector }),
        ...(projector?.textProjectorFlush && { textProjectorFlush: projector.textProjectorFlush }),
        ...(projector?.toolCallTextProjector && {
          toolCallTextProjector: projector.toolCallTextProjector,
        }),
      });
      reply = projector ? projector.projectAssembled(assembled) : assembled;
    } else {
      emitRaw(call, 'request', call.request);
      const {
        data: response,
        providerRequestId,
        responseUrl,
        responseRedirected,
      } = await awaitWithProviderRequestId(create<OpenAI.Chat.ChatCompletion>(call, call.request));
      const requestId = providerRequestId ?? readOpenAICompatibleRequestId(response);
      settlement = beginCallSettlement({
        billing: call.billing,
        ...(call.estimate && { estimate: call.estimate }),
        clientBaseUrl: readClientBaseUrl(call.client),
        request: call.request as unknown as OpenAI.Chat.ChatCompletionCreateParams,
        signal: call.chatOptions?.signal,
        responseUrl,
        responseRedirected,
        ...(requestId !== undefined && { requestId }),
      });
      settlement.observeCompletion(response);
      emitRaw(call, 'response', response);
      const parsed = new OpenAICompatibleResponseParser({
        logger: call.logger,
        ...(projector?.toolCallTextProjector && {
          toolCallTextProjector: projector.toolCallTextProjector,
        }),
      }).parseResponse(response);
      reply = withModel(
        projector ? projector.projectReply(parsed, response) : parsed,
        response.model,
      );
    }
  } catch (error) {
    throw toProviderError(
      error,
      call.provider,
      `${call.label} ${streamed ? 'stream' : 'chat'} failed`,
    );
  }
  call.chatOptions?.onSettlement?.(settlement.statement(isAborted(call)));
  return reply;
}

/**
 * The reply as parsed frames, as they arrive. An abort ends the stream. The call's one statement is
 * made after the last frame; no frame carries usage, and a usage-only chunk yields no frame.
 */
export async function* streamOpenAICompatibleChat(
  call: IOpenAICompatibleChatCall,
): AsyncIterable<TUniversalMessage> {
  let settlement: ICallSettlement;
  try {
    const parser = new OpenAICompatibleResponseParser({ logger: call.logger });
    const projector = beginProjection(call);
    const opened = await openStream(call);
    settlement = opened.settlement;
    for await (const chunk of streamWithAbort(
      observe(call, opened.stream, settlement),
      call.chatOptions?.signal,
    )) {
      const message = parser.parseStreamingChunk(chunk);
      yield* projector ? projector.projectFrame(chunk, message) : message ? [message] : [];
    }
    yield* projector?.flushFrames() ?? [];
  } catch (error) {
    throw toProviderError(error, call.provider, `${call.label} stream failed`);
  }
  call.chatOptions?.onSettlement?.(settlement.statement(isAborted(call)));
}

function isAborted(call: IOpenAICompatibleChatCall): boolean {
  return call.chatOptions?.signal?.aborted === true;
}

function beginProjection(
  call: IOpenAICompatibleChatCall,
): IOpenAICompatibleReplyProjector | undefined {
  return call.replyProjection?.begin({
    tools: call.chatOptions?.tools,
    logger: call.logger,
    onThinkingDelta: call.chatOptions?.onThinkingDelta,
  });
}

async function openStream(call: IOpenAICompatibleChatCall): Promise<{
  stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>;
  settlement: ICallSettlement;
}> {
  const body = {
    ...call.request,
    stream: true,
    ...(call.streamUsage && { stream_options: { include_usage: true } }),
  };
  emitRaw(call, 'request', body);
  const { data, providerRequestId, responseUrl, responseRedirected } =
    await awaitWithProviderRequestId(
      create<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>(call, body),
    );
  const settlement = beginCallSettlement({
    billing: call.billing,
    ...(call.estimate && { estimate: call.estimate }),
    clientBaseUrl: readClientBaseUrl(call.client),
    request: body as unknown as OpenAI.Chat.ChatCompletionCreateParams,
    signal: call.chatOptions?.signal,
    responseUrl,
    responseRedirected,
    ...(providerRequestId !== undefined && { requestId: providerRequestId }),
  });
  return { stream: data, settlement };
}

function create<T>(
  call: IOpenAICompatibleChatCall,
  body: Record<string, unknown>,
): PromiseLike<T> & {
  withResponse?: () => Promise<{
    data: T;
    request_id?: string | null;
    response?: { url: string; redirected?: boolean };
  }>;
} {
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

/**
 * Each chunk reaches the charge observer first, then the raw-payload observer, then the provider's
 * normalizer, then the consumer. The call's usage is read from the normalized chunk.
 */
function observe(
  call: IOpenAICompatibleChatCall,
  stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
  settlement: ICallSettlement,
): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
  async function* charged(): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
    for await (const chunk of stream) {
      settlement.observeChunk(chunk);
      yield chunk;
    }
  }
  const observed = observeProviderNativeRawPayloadStream(charged(), {
    provider: call.provider,
    apiSurface: API_SURFACE,
    onProviderNativeRawPayload: call.chatOptions?.onProviderNativeRawPayload,
  });
  const normalize = call.normalizeChunk;
  return (async function* normalized(): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
    for await (const chunk of observed) {
      const read = normalize ? normalize(chunk) : chunk;
      settlement.observeNormalized(read);
      yield read;
    }
  })();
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
