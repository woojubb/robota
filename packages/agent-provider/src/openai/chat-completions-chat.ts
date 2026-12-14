import { toProviderError } from '@robota-sdk/agent-core';

import {
  completeOpenAICompatibleChat,
  streamOpenAICompatibleChat,
} from '../openai-compatible/chat-call';
import { buildOpenAICompatibleRequestParams } from '../openai-compatible/index';

import { buildOpenAIChatResponseFormat, mergeChatResponseFormat } from './openai-request-format';

import type { IPayloadLogger } from './interfaces/payload-logger';
import type { IOpenAIProviderOptions } from './types';
import type { IOpenAILogData } from './types/api-types';
import type { IOpenAICompatibleChatCall } from '../openai-compatible/chat-call';
import type { TOpenAICompatibleExtraBody } from '../openai-compatible/index';
import type {
  IChatOptions,
  ILogger,
  TTextDeltaCallback,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

export interface IOpenAIChatCompletionsOptions {
  client?: OpenAI;
  messages: TUniversalMessage[];
  chatOptions?: IChatOptions;
  providerOptions: IOpenAIProviderOptions;
  parallelToolCalls?: boolean;
  extraBody?: TOpenAICompatibleExtraBody;
  payloadLogger?: IPayloadLogger;
  logger?: ILogger;
  onTextDelta?: TTextDeltaCallback;
  /** Per-request headers (trusted `traceparent`), sent after the raw request payload is captured. */
  requestHeaders?: Readonly<Record<string, string>>;
  /** The cost the provider states for the counts the endpoint reported. */
  estimate?: IOpenAICompatibleChatCall['estimate'];
}

export async function chatWithOpenAIChatCompletions(
  input: IOpenAIChatCompletionsOptions,
): Promise<TUniversalMessage> {
  const call = buildCall(input, 'chat');
  const streamed = (input.chatOptions?.onTextDelta ?? input.onTextDelta) !== undefined;
  await logPayload(input, call.request, streamed ? 'stream' : 'chat');
  const reply = await completeOpenAICompatibleChat(call);
  if (typeof reply.metadata?.['model'] === 'string' && reply.metadata['model'].trim()) return reply;
  return { ...reply, metadata: { ...reply.metadata, model: call.request.model } };
}

export async function* chatStreamWithOpenAIChatCompletions(
  input: IOpenAIChatCompletionsOptions,
): AsyncIterable<TUniversalMessage> {
  const call = buildCall(input, 'stream');
  await logPayload(input, call.request, 'stream');
  yield* streamOpenAICompatibleChat(call);
}

function buildCall(
  input: IOpenAIChatCompletionsOptions,
  kind: 'chat' | 'stream',
): IOpenAICompatibleChatCall {
  if (!input.client) {
    throw new Error(
      'OpenAI client not available. Either provide a client/apiKey or use an executor.',
    );
  }
  const { estimate } = input;
  let request: IOpenAICompatibleChatCall['request'];
  try {
    request = buildChatRequestParams(input) as unknown as IOpenAICompatibleChatCall['request'];
  } catch (error) {
    throw toProviderError(error, 'openai', `OpenAI ${kind} failed`);
  }
  return {
    client: input.client,
    provider: 'openai',
    label: 'OpenAI',
    request,
    streamUsage: input.providerOptions.includeStreamUsage !== false,
    chatOptions: input.chatOptions,
    onTextDelta: input.onTextDelta,
    requestHeaders: input.requestHeaders,
    logger: input.logger,
    ...(estimate !== undefined && {
      // A reply that names no model was answered by the one the request asked for.
      estimate: (answered) => estimate({ ...answered, model: answered.model ?? request.model }),
    }),
  };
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

async function logPayload(
  input: IOpenAIChatCompletionsOptions,
  requestParams: IOpenAICompatibleChatCall['request'],
  type: 'chat' | 'stream',
): Promise<void> {
  if (!input.payloadLogger?.isEnabled()) {
    return;
  }

  const logData: IOpenAILogData = {
    model: requestParams.model,
    messagesCount: (requestParams.messages as readonly unknown[]).length,
    hasTools: !!requestParams.tools,
    temperature: requestParams.temperature ?? undefined,
    maxTokens: requestParams.max_tokens ?? undefined,
    timestamp: new Date().toISOString(),
  };
  await input.payloadLogger.logPayload(logData, type);
}
