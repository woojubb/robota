import { attestProviderBilledCost, toProviderError } from '@robota-sdk/agent-core';
import {
  observeProviderNativeRawPayloadStream,
  toOpenAICompatibleToolChoice,
} from '../openai-compatible/index';

import { extraBodyWire } from './extra-body';
import {
  attestGroqListPrice,
  createGroqStreamUsage,
  isGroqCompletionsUrl,
  isGroqListPriceRequest,
  isTerminalGroqChunk,
  readGroqListPriceUsage,
} from './groq-list-price';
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
import { vercelChatCharge } from './vercel-generation-charge';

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
    const baseUrl = client.baseURL;
    const requestedModel = requestParams.model;
    const groqListPriceApplies = isGroqListPriceRequest(baseUrl, requestParams);
    const requestOptions = openAIRequestOptions(input.chatOptions?.signal, input.requestHeaders);
    const { data: response, responseUrl, responseRedirected, providerRequestId } = await awaitWithProviderRequestId(
      requestOptions
        ? client.chat.completions.create(requestParams, requestOptions)
        : client.chat.completions.create(requestParams),
    );
    const billedCostUsd = openRouterChargeReader(baseUrl, responseUrl)?.(response.usage);
    const vercel = vercelChatCharge(
      client, { baseUrl, responseUrl, responseRedirected, model: requestedModel }, input.chatOptions?.signal,
    );
    vercel?.observeCompletion(response);
    const groqUsage = groqListPriceApplies && isGroqCompletionsUrl(responseUrl)
      ? readGroqListPriceUsage(response)
      : undefined;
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
    if (vercel) return await vercel.attest(reply);
    return billedCostUsd !== undefined
      ? attestProviderBilledCost(reply, billedCostUsd)
      : attestGroqListPrice(reply, requestParams.model, groqUsage);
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
    const { stream, providerRequestId, charge, groq, vercel } = await startChatCompletionStream(
      client,
      input,
      requestParams,
    );

    let yieldedCharge = false;
    let settlement: { reply: TUniversalMessage; chunk: OpenAI.Chat.ChatCompletionChunk } | undefined;
    for await (const chunk of stream) {
      // A later frame can contradict the candidate. Only settle the final usage frame.
      if (settlement && !vercel) {
        yield settlement.reply;
        settlement = undefined;
      }
      const message = input.responseParser.parseStreamingChunk(chunk);
      if (!message) continue;
      if (settlement) {
        yield attestProviderBilledCost(
          withStreamUsageProvenance(settlement.reply, settlement.chunk, requestParams.model), null,
        );
        settlement = undefined;
      }
      const reply = withProviderRequestId(message, providerRequestId);
      if ((groq && chunk.usage && isTerminalGroqChunk(chunk)) || vercel?.isUsageChunk(chunk)) {
        settlement = { reply, chunk };
        continue;
      }
      // Only the first terminal usage chunk may carry the per-request charge.
      if (!yieldedCharge && charge.chunk === chunk && chunk.usage) {
        yieldedCharge = true;
        yield attestProviderBilledCost(
          withStreamUsageProvenance(reply, chunk, requestParams.model),
          charge.cost,
        );
      } else {
        yield reply;
      }
    }
    if (settlement) {
      const reply = withStreamUsageProvenance(settlement.reply, settlement.chunk, requestParams.model);
      yield vercel ? await vercel.attest(reply) : attestGroqListPrice(
        reply, requestParams.model, input.chatOptions?.signal?.aborted ? undefined : groq?.usage,
      );
    }
  } catch (error) {
    throw toProviderError(error, 'openai', 'OpenAI stream failed');
  }
}

function withStreamUsageProvenance(
  reply: TUniversalMessage,
  chunk: OpenAI.Chat.ChatCompletionChunk,
  requestedModel: string,
): TUniversalMessage {
  const usage = chunk.usage;
  return {
    ...reply,
    metadata: {
      ...reply.metadata,
      model: chunk.model || requestedModel,
      usageProvenance:
        usage?.prompt_tokens !== undefined &&
        usage.completion_tokens !== undefined &&
        usage.total_tokens !== undefined
          ? 'complete'
          : 'partial',
    },
  };
}

async function startChatCompletionStream(
  client: OpenAI,
  input: IOpenAIChatCompletionsOptions,
  requestParams: OpenAI.Chat.ChatCompletionCreateParamsStreaming,
) {
  const baseUrl = client.baseURL;
  const requestedModel = requestParams.model;
  const groqListPriceApplies = isGroqListPriceRequest(baseUrl, requestParams);
  const { data, providerRequestId, responseUrl, responseRedirected } = await awaitWithProviderRequestId(
    client.chat.completions.create(
      requestParams,
      openAIRequestOptions(input.chatOptions?.signal, input.requestHeaders),
    ),
  );

  const readCharge = openRouterChargeReader(baseUrl, responseUrl);
  const vercel = vercelChatCharge(
    client, { baseUrl, responseUrl, responseRedirected, model: requestedModel }, input.chatOptions?.signal,
  );
  const groq = groqListPriceApplies && isGroqCompletionsUrl(responseUrl)
    ? createGroqStreamUsage()
    : undefined;
  let normalizedChunk: OpenAI.Chat.ChatCompletionChunk | undefined;
  const charge: { chunk?: OpenAI.Chat.ChatCompletionChunk; cost: number | null | undefined } = {
    cost: readCharge?.(),
  };
  async function* captureTerminalUsage() {
    for await (const chunk of data) {
      if (readCharge && !charge.chunk && chunk.choices?.length === 0 && chunk.usage) {
        charge.chunk = chunk;
        charge.cost = readCharge(chunk.usage);
      }
      normalizedChunk = groq?.observe(chunk);
      vercel?.observeChunk(chunk);
      yield chunk;
    }
  }

  const rawStream = observeProviderNativeRawPayloadStream(
    readCharge || groq || vercel ? captureTerminalUsage() : data,
    {
      provider: 'openai',
      apiSurface: 'chat-completions',
      onProviderNativeRawPayload: input.chatOptions?.onProviderNativeRawPayload,
    },
  );
  async function* withNormalizedGroqUsage() {
    for await (const chunk of rawStream) yield normalizedChunk ?? chunk;
  }

  return { stream: groq ? withNormalizedGroqUsage() : rawStream, providerRequestId, charge, groq, vercel };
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
    const { stream, providerRequestId, charge, groq, vercel } = await startChatCompletionStream(
      client,
      input,
      requestParams,
    );
    const assembled = await assembleOpenAIStream({
      stream,
      onTextDelta: input.chatOptions?.onTextDelta ?? input.onTextDelta,
      signal: input.chatOptions?.signal,
    });
    const reply = withProviderRequestId(assembled, providerRequestId);
    if (vercel) return await vercel.attest(reply);
    return charge.cost !== undefined
      ? attestProviderBilledCost(reply, charge.cost)
      : attestGroqListPrice(reply, requestParams.model, groq?.usage);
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
