import { toProviderError } from '@robota-sdk/agent-core';
import {
  buildOpenAICompatibleRequestParams,
  observeProviderNativeRawPayloadStream,
} from '../openai-compatible/index';

import { buildOpenAIChatResponseFormat, mergeChatResponseFormat } from './openai-request-format';
import {
  awaitWithProviderRequestId,
  readOpenAIRequestId,
  withProviderRequestId,
} from './request-id';
import { openAIRequestOptions } from './request-options';
import { assembleOpenAIStream } from './streaming/stream-assembler';

import type { IPayloadLogger } from './interfaces/payload-logger';
import type { OpenAIResponseParser } from './parsers/response-parser';
import type { IOpenAIProviderOptions } from './types';
import type { IOpenAILogData } from './types/api-types';
import type { TOpenAICompatibleExtraBody } from '../openai-compatible/index';
import type { IChatOptions, TTextDeltaCallback, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

export interface IOpenAIChatCompletionsOptions {
  client?: OpenAI;
  messages: TUniversalMessage[];
  chatOptions?: IChatOptions;
  providerOptions: IOpenAIProviderOptions;
  parallelToolCalls?: boolean;
  extraBody?: TOpenAICompatibleExtraBody;
  payloadLogger?: IPayloadLogger;
  responseParser: OpenAIResponseParser;
  onTextDelta?: TTextDeltaCallback;
  /** Per-request headers (trusted `traceparent`), sent after the raw request payload is captured. */
  requestHeaders?: Readonly<Record<string, string>>;
}

export async function chatWithOpenAIChatCompletions(
  input: IOpenAIChatCompletionsOptions,
): Promise<TUniversalMessage> {
  const client = requireClient(input.client);

  try {
    const requestParams = buildChatRequestParams(input);
    const textDeltaCb = input.chatOptions?.onTextDelta ?? input.onTextDelta;
    if (textDeltaCb) {
      return await chatWithStreamingAssembly(client, input, {
        ...requestParams,
        stream: true,
        ...buildStreamOptions(input),
      });
    }

    await logPayload(input, requestParams, 'chat');
    input.chatOptions?.onProviderNativeRawPayload?.({
      provider: 'openai',
      apiSurface: 'chat-completions',
      payloadKind: 'request',
      payload: requestParams,
    });
    const requestOptions = openAIRequestOptions(input.chatOptions?.signal, input.requestHeaders);
    const { data: response, providerRequestId } = await awaitWithProviderRequestId(
      requestOptions
        ? client.chat.completions.create(requestParams, requestOptions)
        : client.chat.completions.create(requestParams),
    );
    input.chatOptions?.onProviderNativeRawPayload?.({
      provider: 'openai',
      apiSurface: 'chat-completions',
      payloadKind: 'response',
      payload: response,
    });
    const message = input.responseParser.parseResponse(response);
    const reportedModel = response.model;
    const reply = withProviderRequestId(
      {
        ...message,
        metadata: {
          ...message.metadata,
          model:
            typeof reportedModel === 'string' && reportedModel.trim()
              ? reportedModel
              : requestParams.model,
        },
      },
      providerRequestId ?? readOpenAIRequestId(response),
    );
    return reply;
  } catch (error) {
    throw toProviderError(error, 'openai', 'OpenAI chat failed');
  }
}

export async function* chatStreamWithOpenAIChatCompletions(
  input: IOpenAIChatCompletionsOptions,
): AsyncIterable<TUniversalMessage> {
  const client = requireClient(input.client);

  try {
    const requestParams: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
      ...buildChatRequestParams(input),
      stream: true,
      ...buildStreamOptions(input),
    };

    await logPayload(input, requestParams, 'stream');
    input.chatOptions?.onProviderNativeRawPayload?.({
      provider: 'openai',
      apiSurface: 'chat-completions',
      payloadKind: 'request',
      payload: requestParams,
    });
    const { stream, providerRequestId } = await startChatCompletionStream(
      client,
      input,
      requestParams,
    );

    for await (const chunk of stream) {
      const message = input.responseParser.parseStreamingChunk(chunk);
      if (!message) continue;
      yield withProviderRequestId(message, providerRequestId);
    }
  } catch (error) {
    throw toProviderError(error, 'openai', 'OpenAI stream failed');
  }
}

async function startChatCompletionStream(
  client: OpenAI,
  input: IOpenAIChatCompletionsOptions,
  requestParams: OpenAI.Chat.ChatCompletionCreateParamsStreaming,
) {
  const { data, providerRequestId } = await awaitWithProviderRequestId(
    client.chat.completions.create(
      requestParams,
      openAIRequestOptions(input.chatOptions?.signal, input.requestHeaders),
    ),
  );

  const stream = observeProviderNativeRawPayloadStream(data, {
    provider: 'openai',
    apiSurface: 'chat-completions',
    onProviderNativeRawPayload: input.chatOptions?.onProviderNativeRawPayload,
  });

  return { stream, providerRequestId };
}

/**
 * Streaming requests opt into token usage via `stream_options: { include_usage: true }`
 * unless the provider sets `includeStreamUsage: false`. Only ever sent on streaming requests.
 */
function buildStreamOptions(
  input: IOpenAIChatCompletionsOptions,
): { stream_options: { include_usage: true } } | Record<string, never> {
  if (input.providerOptions.includeStreamUsage === false) {
    return {};
  }
  return { stream_options: { include_usage: true } };
}

/**
 * The shared builder writes everything the wire family has in common. The provider-level response
 * format, which may carry a schema description and strict flag, is this provider's own and replaces
 * the per-call format the builder would have sent.
 */
function buildChatRequestParams(
  input: IOpenAIChatCompletionsOptions,
): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
  const responseFormat = buildOpenAIChatResponseFormat(
    mergeChatResponseFormat(input.providerOptions, input.chatOptions?.responseFormat),
  );
  return {
    ...buildOpenAICompatibleRequestParams({
      messages: input.messages,
      options: { ...input.chatOptions, responseFormat: undefined },
      defaultModel: input.providerOptions.defaultModel,
      extraBody: input.extraBody,
      parallelToolCalls: input.parallelToolCalls,
      strictTools: input.providerOptions.strictTools,
    }),
    ...(responseFormat !== undefined && { response_format: responseFormat }),
  } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming;
}

async function chatWithStreamingAssembly(
  client: OpenAI,
  input: IOpenAIChatCompletionsOptions,
  requestParams: OpenAI.Chat.ChatCompletionCreateParamsStreaming,
): Promise<TUniversalMessage> {
  try {
    await logPayload(input, requestParams, 'stream');
    input.chatOptions?.onProviderNativeRawPayload?.({
      provider: 'openai',
      apiSurface: 'chat-completions',
      payloadKind: 'request',
      payload: requestParams,
    });
    const { stream, providerRequestId } = await startChatCompletionStream(
      client,
      input,
      requestParams,
    );
    const assembled = await assembleOpenAIStream({
      stream,
      onTextDelta: input.chatOptions?.onTextDelta ?? input.onTextDelta,
      signal: input.chatOptions?.signal,
    });
    return withProviderRequestId(assembled, providerRequestId);
  } catch (error) {
    throw toProviderError(error, 'openai', 'OpenAI stream failed');
  }
}

async function logPayload(
  input: IOpenAIChatCompletionsOptions,
  requestParams:
    | OpenAI.Chat.ChatCompletionCreateParamsNonStreaming
    | OpenAI.Chat.ChatCompletionCreateParamsStreaming,
  type: 'chat' | 'stream',
): Promise<void> {
  if (!input.payloadLogger?.isEnabled()) {
    return;
  }

  const logData: IOpenAILogData = {
    model: requestParams.model,
    messagesCount: requestParams.messages.length,
    hasTools: !!requestParams.tools,
    temperature: requestParams.temperature ?? undefined,
    maxTokens: requestParams.max_tokens ?? undefined,
    timestamp: new Date().toISOString(),
  };
  await input.payloadLogger.logPayload(logData, type);
}

function requireClient(client: OpenAI | undefined): OpenAI {
  if (!client) {
    throw new Error(
      'OpenAI client not available. Either provide a client/apiKey or use an executor.',
    );
  }
  return client;
}
