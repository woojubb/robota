import { toProviderError } from '@robota-sdk/agent-core';

import { streamWithAbort } from './abortable-stream';
import { readClientBaseUrl } from './call-billing';
import { beginCallSettlement, withStreamUsageEvidence } from './call-settlement';
import { observeProviderNativeRawPayloadStream } from './native-payload-observer';
import {
  awaitWithProviderRequestId,
  readOpenAICompatibleRequestId,
  withProviderRequestId,
} from './request-id';
import { openAICompatibleRequestOptions } from './request-options';
import { OpenAICompatibleResponseParser } from './response-parser';
import { assembleOpenAICompatibleStream } from './stream-assembler';

import type { IOpenAICompatibleBilling } from './call-billing';
import type { ICallSettlement } from './call-settlement';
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
  /** Rewrites each streamed chunk after the charge and raw-payload observers saw it, before it is parsed. */
  readonly normalizeChunk?: TOpenAICompatibleChunkNormalizer;
  /** Projects the reply after the charge and raw-payload observers; usage and request id stay as the wire gave them. */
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
 * to the charge observer, then the raw-payload observer, then the parser or assembler.
 */
export async function completeOpenAICompatibleChat(
  call: IOpenAICompatibleChatCall,
): Promise<TUniversalMessage> {
  const onTextDelta = call.chatOptions?.onTextDelta ?? call.onTextDelta;
  const streamed = onTextDelta !== undefined;
  const projector = beginProjection(call);
  try {
    if (streamed) {
      const { stream, providerRequestId, settlement } = await openStream(call);
      const assembled = await assembleOpenAICompatibleStream({
        stream: observe(call, stream, settlement),
        onTextDelta,
        signal: call.chatOptions?.signal,
        ...(projector?.textProjector && { textProjector: projector.textProjector }),
        ...(projector?.textProjectorFlush && { textProjectorFlush: projector.textProjectorFlush }),
        ...(projector?.toolCallTextProjector && {
          toolCallTextProjector: projector.toolCallTextProjector,
        }),
      });
      const projected = projector
        ? withWireUsage(assembled, projector.projectAssembled(assembled))
        : assembled;
      return settle(call, settlement, withProviderRequestId(projected, providerRequestId));
    }

    emitRaw(call, 'request', call.request);
    const {
      data: response,
      providerRequestId,
      responseUrl,
      responseRedirected,
    } = await awaitWithProviderRequestId(create<OpenAI.Chat.ChatCompletion>(call, call.request));
    const settlement = beginCallSettlement({
      billing: call.billing,
      clientBaseUrl: readClientBaseUrl(call.client),
      request: call.request as unknown as OpenAI.Chat.ChatCompletionCreateParams,
      signal: call.chatOptions?.signal,
      responseUrl,
      responseRedirected,
    });
    settlement?.observeCompletion(response);
    emitRaw(call, 'response', response);
    const parsed = new OpenAICompatibleResponseParser({
      logger: call.logger,
      ...(projector?.toolCallTextProjector && {
        toolCallTextProjector: projector.toolCallTextProjector,
      }),
    }).parseResponse(response);
    const projected = projector
      ? withWireUsage(parsed, projector.projectReply(parsed, response))
      : parsed;
    return settle(
      call,
      settlement,
      withModel(
        withProviderRequestId(
          projected,
          providerRequestId ?? readOpenAICompatibleRequestId(response),
        ),
        response.model,
      ),
    );
  } catch (error) {
    throw toProviderError(
      error,
      call.provider,
      `${call.label} ${streamed ? 'stream' : 'chat'} failed`,
    );
  }
}

/**
 * The reply as parsed frames, as they arrive. An abort ends the stream. When the cost rule states a
 * cost, the final usage frame is held until the stream ends and carries the call's one cost; a usage
 * frame a later frame replaced is released with its cost unknown.
 */
export async function* streamOpenAICompatibleChat(
  call: IOpenAICompatibleChatCall,
): AsyncIterable<TUniversalMessage> {
  try {
    const parser = new OpenAICompatibleResponseParser({ logger: call.logger });
    const projector = beginProjection(call);
    const { stream, providerRequestId, settlement } = await openStream(call);
    let held: TUniversalMessage | undefined;
    for await (const chunk of streamWithAbort(
      observe(call, stream, settlement),
      call.chatOptions?.signal,
    )) {
      const message = parser.parseStreamingChunk(chunk);
      const frames = settledFrames(
        projector ? projector.projectFrame(chunk, message) : message ? [message] : [],
        message,
        settlement !== undefined && chunk.usage != null,
      );
      for (const [index, frame] of frames.entries()) {
        const reply = withProviderRequestId(frame, providerRequestId);
        if (held && settlement) {
          yield settlement.supersede(held);
          held = undefined;
        }
        if (settlement && chunk.usage && index === frames.length - 1) {
          held = withStreamUsageEvidence(reply, chunk);
        } else yield reply;
      }
    }
    for (const frame of projector?.flushFrames() ?? []) {
      yield withProviderRequestId(frame, providerRequestId);
    }
    if (held && settlement) {
      yield await settlement.settle(held, call.chatOptions?.signal?.aborted === true);
    }
  } catch (error) {
    throw toProviderError(error, call.provider, `${call.label} stream failed`);
  }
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

/**
 * A usage frame the cost rule settles keeps the wire's usage: a projection may reshape the frames of
 * a chunk, but it can neither drop the frame that carries the call's usage nor change its counts.
 * A frame kept for the usage alone carries no text, so text the projection held back stays held.
 */
function settledFrames(
  frames: readonly TUniversalMessage[],
  wire: TUniversalMessage | null | undefined,
  settles: boolean,
): readonly TUniversalMessage[] {
  if (!settles || !wire) return frames;
  if (frames.length === 0) return [{ ...wire, content: '' } as TUniversalMessage];
  return [...frames.slice(0, -1), withWireUsage(wire, frames[frames.length - 1]!)];
}

/** A projection reads text; the usage is the wire's. */
function withWireUsage(wire: TUniversalMessage, projected: TUniversalMessage): TUniversalMessage {
  const { usage: _projectedUsage, ...rest } = projected as unknown as Record<string, unknown>;
  const { usage } = wire as { usage?: unknown };
  return (usage === undefined ? rest : { ...rest, usage }) as unknown as TUniversalMessage;
}

/** The reply with the call's cost stated by the rule; unchanged when the rule states nothing. */
async function settle(
  call: IOpenAICompatibleChatCall,
  settlement: ICallSettlement | undefined,
  reply: TUniversalMessage,
): Promise<TUniversalMessage> {
  return settlement ? settlement.settle(reply, call.chatOptions?.signal?.aborted === true) : reply;
}

async function openStream(call: IOpenAICompatibleChatCall): Promise<{
  stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>;
  providerRequestId?: string;
  settlement?: ICallSettlement;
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
    clientBaseUrl: readClientBaseUrl(call.client),
    request: body as unknown as OpenAI.Chat.ChatCompletionCreateParams,
    signal: call.chatOptions?.signal,
    responseUrl,
    responseRedirected,
  });
  return {
    stream: data,
    ...(providerRequestId !== undefined && { providerRequestId }),
    ...(settlement && { settlement }),
  };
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
 * normalizer, then the consumer.
 */
function observe(
  call: IOpenAICompatibleChatCall,
  stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
  settlement: ICallSettlement | undefined,
): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
  async function* charged(): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
    for await (const chunk of stream) {
      settlement?.observeChunk(chunk);
      yield chunk;
    }
  }
  const observed = observeProviderNativeRawPayloadStream(settlement ? charged() : stream, {
    provider: call.provider,
    apiSurface: API_SURFACE,
    onProviderNativeRawPayload: call.chatOptions?.onProviderNativeRawPayload,
  });
  const normalize = call.normalizeChunk;
  if (!normalize) return observed;
  return (async function* normalized(): AsyncIterable<OpenAI.Chat.ChatCompletionChunk> {
    for await (const chunk of observed) yield normalize(chunk);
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
