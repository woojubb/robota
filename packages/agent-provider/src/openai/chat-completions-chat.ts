import { attestProviderBilledCost, toProviderError } from '@robota-sdk/agent-core';
import {
  observeProviderNativeRawPayloadStream,
  toOpenAICompatibleToolChoice,
} from '../openai-compatible/index';

import { extraBodyWire } from './extra-body';
import { convertToOpenAIMessages, convertToOpenAITools } from './message-converter';
import { buildOpenAIChatResponseFormat, mergeChatResponseFormat } from './openai-request-format';
import { openRouterChargeReader } from './openrouter-charge';
import { parallelToolCallsWire } from './parallel-tool-policy';
import {
  awaitWithProviderRequestId,
  readOpenAIRequestId,
  withProviderRequestId,
} from './request-id';
import { openAIRequestOptions } from './request-options';
import { assembleOpenAIStream } from './streaming/stream-assembler';

import type { IPayloadLogger } from './interfaces/payload-logger';
import type { OpenAIResponseParser } from './parsers/response-parser';
import type { IOpenAIProviderOptions, TOpenAIExtraBody } from './types';
import type { IOpenAILogData } from './types/api-types';
import type { IChatOptions, TTextDeltaCallback, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

export interface IOpenAIChatCompletionsOptions {
  client?: OpenAI;
  messages: TUniversalMessage[];
  chatOptions?: IChatOptions;
  providerOptions: IOpenAIProviderOptions;
  parallelToolCalls?: boolean;
  extraBody?: TOpenAIExtraBody;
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
    const { data: response, responseUrl, providerRequestId } = await awaitWithProviderRequestId(
      requestOptions
        ? client.chat.completions.create(requestParams, requestOptions)
        : client.chat.completions.create(requestParams),
    );
    const billedCostUsd = openRouterChargeReader(client.baseURL, responseUrl)?.(response.usage);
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
    return attestProviderBilledCost(reply, billedCostUsd);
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
    const { stream, providerRequestId, charge } = await startChatCompletionStream(
      client,
      input,
      requestParams,
    );

    let yieldedCharge = false;
    for await (const chunk of stream) {
      const message = input.responseParser.parseStreamingChunk(chunk);
      if (!message) continue;
      const reply = withProviderRequestId(message, providerRequestId);
      // Only the first terminal usage chunk may carry the per-request charge.
      if (!yieldedCharge && charge.chunk === chunk && chunk.usage) {
        yieldedCharge = true;
        yield attestProviderBilledCost(
          {
            ...reply,
            metadata: {
              ...reply.metadata,
              model: chunk.model || requestParams.model,
              usageProvenance:
                chunk.usage.prompt_tokens !== undefined &&
                chunk.usage.completion_tokens !== undefined &&
                chunk.usage.total_tokens !== undefined
                  ? 'complete'
                  : 'partial',
            },
          },
          charge.cost,
        );
      } else {
        yield reply;
      }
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
  const { data, providerRequestId, responseUrl } = await awaitWithProviderRequestId(
    client.chat.completions.create(
      requestParams,
      openAIRequestOptions(input.chatOptions?.signal, input.requestHeaders),
    ),
  );

  const readCharge = openRouterChargeReader(client.baseURL, responseUrl);
  const charge: { chunk?: OpenAI.Chat.ChatCompletionChunk; cost: number | null | undefined } = {
    cost: readCharge?.(),
  };
  async function* captureTerminalUsage() {
    for await (const chunk of data) {
      if (readCharge && !charge.chunk && chunk.choices?.length === 0 && chunk.usage) {
        charge.chunk = chunk;
        charge.cost = readCharge(chunk.usage);
      }
      yield chunk;
    }
  }

  const stream = observeProviderNativeRawPayloadStream(
    readCharge ? captureTerminalUsage() : data,
    {
      provider: 'openai',
      apiSurface: 'chat-completions',
      onProviderNativeRawPayload: input.chatOptions?.onProviderNativeRawPayload,
    },
  );
  return { stream, providerRequestId, charge };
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

function buildChatRequestParams(
  input: IOpenAIChatCompletionsOptions,
): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
  const openaiMessages = convertToOpenAIMessages(input.messages);
  const model = input.chatOptions?.model ?? input.providerOptions.defaultModel;
  if (!model) {
    throw new Error(
      'Model is required in chat options. Please specify a model in defaultModel configuration.',
    );
  }

  const responseFormat = buildOpenAIChatResponseFormat(
    mergeChatResponseFormat(input.providerOptions, input.chatOptions?.responseFormat),
  );
  return {
    ...extraBodyWire(input.extraBody),
    model,
    messages: openaiMessages,
    ...(input.chatOptions?.temperature !== undefined && {
      temperature: input.chatOptions.temperature,
    }),
    ...(input.chatOptions?.maxTokens !== undefined && { max_tokens: input.chatOptions.maxTokens }),
    // The policy only constrains tool calls; Chat Completions may reject it without `tools`.
    ...(input.chatOptions?.tools && {
      tools: convertToOpenAITools(input.chatOptions.tools, input.providerOptions.strictTools),
      tool_choice: toOpenAICompatibleToolChoice(input.chatOptions.toolChoice),
      ...parallelToolCallsWire(input.parallelToolCalls),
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
    const { stream, providerRequestId, charge } = await startChatCompletionStream(
      client,
      input,
      requestParams,
    );
    const assembled = await assembleOpenAIStream({
      stream,
      onTextDelta: input.chatOptions?.onTextDelta ?? input.onTextDelta,
      signal: input.chatOptions?.signal,
    });
    return attestProviderBilledCost(withProviderRequestId(assembled, providerRequestId), charge.cost);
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
