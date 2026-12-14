import { randomId } from '@robota-sdk/agent-core';

import { buildGeminiToolFields, usesGoogleSearch, contentsForModel } from './google-search';
import { hasImagePart, buildResponseModalities, buildGenerationConfig } from './image-operations';
import {
  convertToGeminiRequestFormat,
  convertFromGeminiResponse,
  convertToolsToGeminiFormat,
} from './message-converter';
import { readGeminiResponseId } from './provider-request-id';
import { mapGeminiUsageMetadata } from './usage';
import {
  createGeminiReplyRecord,
  geminiReplyUnits,
  geminiReplyMetadata,
  recordGeminiResponse,
  type IGeminiReplyRecord,
} from './reply-record';
import { toGeminiFunctionCallingConfig } from './tool-schema-converter';

import type { IGeminiProviderOptions } from './types';
import type { GoogleGenAI } from '@google/genai';
import type { Content, GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import type {
  TUniversalMessage,
  IAssistantMessage,
  IChatOptions,
  IProviderCallStatement,
} from '@robota-sdk/agent-core';

/** What one answered Gemini request said about itself, as the endpoint gave it. */
export interface IGeminiCallWire {
  /** The requested model. */
  readonly model: string;
  readonly usage?: IProviderCallStatement['usage'];
  /** Counts of billable things that are not tokens, by unit name. */
  readonly units?: Readonly<Record<string, number>>;
  readonly requestId?: string;
}

/** Receives the wire facts of one call exactly once, when the call has been answered. */
export type TGeminiCallSettle = (wire: IGeminiCallWire) => void;

/**
 * Execute a direct (non-streaming) chat request against the Gemini API.
 */
export async function executeDirect(
  client: GoogleGenAI,
  providerOptions: IGeminiProviderOptions,
  messages: TUniversalMessage[],
  options?: IChatOptions,
  providerName = 'gemini',
  requestHeaders: Readonly<Record<string, string>> = {},
  settle?: TGeminiCallSettle,
): Promise<TUniversalMessage> {
  const model = resolveGeminiModel(providerOptions, options);
  const responseModalities = buildResponseModalities(
    messages,
    providerOptions.defaultResponseModalities,
    options?.google?.responseModalities,
  );

  if (options?.onTextDelta && !responseModalities.includes('IMAGE')) {
    return assembleStreamingChatResponse(
      client,
      providerOptions,
      messages,
      options,
      providerName,
      requestHeaders,
      settle,
    );
  }

  const requestFormat = convertToGeminiRequestFormat(messages);
  const genConfig = buildGenerationConfig(messages, providerOptions, { ...options, model });
  const request = buildGenerateContentRequest(
    client,
    providerOptions,
    model,
    requestFormat.contents,
    genConfig,
    options,
    requestFormat.systemInstruction,
  );

  emitGeminiNativeRawPayload(options, providerName, 'request', request);
  const result = await client.models.generateContent(withRequestHeaders(request, requestHeaders));
  emitGeminiNativeRawPayload(options, providerName, 'response', result);

  const convertedResponse = convertFromGeminiResponse(result);
  if (responseModalities.includes('IMAGE') && !hasImagePart(convertedResponse.parts)) {
    throw new Error(
      'Gemini response did not include an image part while IMAGE modality was requested.',
    );
  }
  const record = createGeminiReplyRecord();
  recordGeminiResponse(record, result, convertedResponse);
  const reportedModel = result.modelVersion;
  const usage = mapGeminiUsageMetadata(result.usageMetadata);
  const requestId = readGeminiResponseId(result);
  settle?.({
    model,
    ...(usage !== undefined && { usage }),
    units: geminiReplyUnits(record),
    ...(requestId !== undefined && { requestId }),
  });
  return {
    ...convertedResponse,
    metadata: {
      ...convertedResponse.metadata,
      ...geminiReplyMetadata(record, usesGoogleSearch(request)),
      model: typeof reportedModel === 'string' && reportedModel.trim() ? reportedModel : model,
    },
  };
}

/**
 * Execute a streaming chat request against the Gemini API.
 */
export async function* executeDirectStream(
  client: GoogleGenAI,
  providerOptions: IGeminiProviderOptions,
  messages: TUniversalMessage[],
  options?: IChatOptions,
  providerName = 'gemini',
  requestHeaders: Readonly<Record<string, string>> = {},
  settle?: TGeminiCallSettle,
): AsyncIterable<TUniversalMessage> {
  const model = resolveGeminiModel(providerOptions, options);
  const responseModalities = buildResponseModalities(
    messages,
    providerOptions.defaultResponseModalities,
    options?.google?.responseModalities,
  );
  if (responseModalities.includes('IMAGE')) {
    throw new Error('Google provider does not support streaming image modality responses.');
  }

  const requestFormat = convertToGeminiRequestFormat(messages);
  const genConfig = buildGenerationConfig(messages, providerOptions, { ...options, model });
  const request = buildGenerateContentRequest(
    client,
    providerOptions,
    model,
    requestFormat.contents,
    genConfig,
    options,
    requestFormat.systemInstruction,
  );

  emitGeminiNativeRawPayload(options, providerName, 'request', request);
  const stream = await client.models.generateContentStream(
    withRequestHeaders(request, requestHeaders),
  );
  const record = createGeminiReplyRecord();
  const wire = createStreamWire();
  let failed = false;
  try {
    yield* streamResponseChunks(stream, options, providerName, record, wire);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!failed && settle) {
      // A stream that ended without usage, or that the consumer stopped early, is incomplete evidence.
      settle({
        model,
        usage: wire.usage ?? { incomplete: true },
        units: geminiReplyUnits(record),
        ...(wire.requestId !== undefined && { requestId: wire.requestId }),
      });
    }
  }
  const metadata = geminiReplyMetadata(record, usesGoogleSearch(request));
  if (Object.keys(metadata).length > 0) {
    yield {
      id: randomId(),
      role: 'assistant',
      content: null,
      state: 'complete',
      timestamp: new Date(),
      metadata,
    };
  }
}

interface IStreamWire {
  /** The latest usage the stream reported (usage is cumulative across chunks). */
  usage?: NonNullable<IProviderCallStatement['usage']>;
  /** The first non-empty response id seen across chunks. */
  requestId?: string;
}

function createStreamWire(): IStreamWire {
  return {};
}

async function* streamResponseChunks(
  stream: AsyncIterable<GenerateContentResponse>,
  options: IChatOptions | undefined,
  providerName: string,
  record: IGeminiReplyRecord,
  wire: IStreamWire,
): AsyncIterable<TUniversalMessage> {
  let sequence = 0;
  for await (const chunk of stream) {
    emitGeminiNativeRawPayload(options, providerName, 'stream_event', chunk, sequence);
    sequence++;
    wire.requestId ??= readGeminiResponseId(chunk);
    const usage = mapGeminiUsageMetadata(chunk.usageMetadata);
    if (usage !== undefined) wire.usage = usage;
    const convertedChunk = convertStreamChunk(chunk);
    recordGeminiResponse(record, chunk, convertedChunk);
    if (convertedChunk) {
      if (typeof convertedChunk.content === 'string') {
        options?.onTextDelta?.(convertedChunk.content);
      }
      yield convertedChunk;
      continue;
    }
    const text = extractStreamText(chunk);
    if (text) {
      options?.onTextDelta?.(text);
      yield {
        id: randomId(),
        role: 'assistant',
        content: text,
        state: 'complete' as const,
        timestamp: new Date(),
      };
    }
  }
}

function buildGenerateContentRequest(
  client: GoogleGenAI,
  providerOptions: IGeminiProviderOptions,
  model: string,
  contents: Content[],
  generationOptions: GenerateContentParameters['config'],
  options?: IChatOptions,
  systemInstruction?: string,
): GenerateContentParameters {
  const config: NonNullable<GenerateContentParameters['config']> = { ...generationOptions };
  if (systemInstruction) {
    config.systemInstruction = systemInstruction;
  }
  // Map json_schema onto Gemini's native structured-output surface.
  if (options?.responseFormat?.type === 'json_schema') {
    config.responseMimeType = 'application/json';
    config.responseSchema = options.responseFormat.schema;
  } else if (options?.responseFormat?.type === 'json_object') {
    config.responseMimeType = 'application/json';
  }
  const functionTools =
    options?.tools && options.tools.length > 0
      ? { functionDeclarations: convertToolsToGeminiFormat(options.tools) }
      : undefined;
  const toolFields = buildGeminiToolFields({
    enabled: providerOptions.enableWebTools === true,
    model,
    vertex: isVertexClient(client),
    options,
    config,
    hasFunctionTools: functionTools !== undefined,
    functionTools,
  });
  Object.assign(config, toolFields);
  if (
    functionTools !== undefined &&
    toolFields.toolConfig === undefined &&
    options?.toolChoice !== undefined
  ) {
    config.toolConfig = {
      functionCallingConfig: toGeminiFunctionCallingConfig(options.toolChoice),
    };
  }
  return {
    model,
    contents: contentsForModel(contents, model, isVertexClient(client)),
    config,
  };
}

function isVertexClient(client: GoogleGenAI): boolean {
  return (client as { vertexai?: unknown }).vertexai === true;
}

function resolveGeminiModel(
  providerOptions: IGeminiProviderOptions,
  options?: IChatOptions,
): string {
  const model = options?.model ?? providerOptions.defaultModel;
  if (!model) {
    throw new Error(
      'Model is required in chat options. Please specify a model in defaultModel configuration.',
    );
  }
  return model;
}

async function assembleStreamingChatResponse(
  client: GoogleGenAI,
  providerOptions: IGeminiProviderOptions,
  messages: TUniversalMessage[],
  options: IChatOptions,
  providerName = 'gemini',
  requestHeaders: Readonly<Record<string, string>> = {},
  settle?: TGeminiCallSettle,
): Promise<TUniversalMessage> {
  const textParts: string[] = [];
  const toolCalls: NonNullable<IAssistantMessage['toolCalls']> = [];
  let metadata: TUniversalMessage['metadata'];
  for await (const chunk of executeDirectStream(
    client,
    providerOptions,
    messages,
    options,
    providerName,
    requestHeaders,
    settle,
  )) {
    if (typeof chunk.content === 'string') {
      textParts.push(chunk.content);
    }
    if (chunk.role === 'assistant') {
      const assistantChunk = chunk as IAssistantMessage;
      for (const toolCall of assistantChunk.toolCalls ?? []) {
        if (!toolCalls.some((existing) => existing.id === toolCall.id)) {
          toolCalls.push(toolCall);
        }
      }
    }
    if (chunk.metadata && Object.keys(chunk.metadata).length > 0) {
      metadata = { ...metadata, ...chunk.metadata } as TUniversalMessage['metadata'];
    }
  }
  const content = textParts.join('');
  return {
    id: randomId(),
    role: 'assistant',
    content,
    parts: content.length > 0 ? [{ type: 'text', text: content }] : [],
    ...(toolCalls.length > 0 && { toolCalls }),
    ...(metadata && { metadata }),
    state: 'complete',
    timestamp: new Date(),
  };
}

/**
 * The request as sent: per-call `httpOptions.headers` added to a COPY, so the object already handed
 * to raw-payload capture never carries them. Without headers the captured object is sent as is.
 */
function withRequestHeaders(
  request: GenerateContentParameters,
  headers: Readonly<Record<string, string>>,
): GenerateContentParameters {
  if (Object.keys(headers).length === 0) return request;
  const config = request.config ?? {};
  return {
    ...request,
    config: {
      ...config,
      httpOptions: {
        ...config.httpOptions,
        headers: { ...config.httpOptions?.headers, ...headers },
      },
    },
  };
}

function emitGeminiNativeRawPayload(
  options: IChatOptions | undefined,
  providerName: string,
  payloadKind: 'request' | 'response' | 'stream_event',
  payload: object,
  sequence?: number,
): void {
  options?.onProviderNativeRawPayload?.({
    provider: providerName,
    apiSurface: 'gemini-generate-content',
    payloadKind,
    ...(sequence !== undefined && { sequence }),
    payload,
  });
}

function extractStreamText(
  chunk: GenerateContentResponse | { readonly text?: () => string },
): string | undefined {
  const textValue = chunk.text;
  return typeof textValue === 'function' ? textValue() : textValue;
}

function convertStreamChunk(chunk: GenerateContentResponse): TUniversalMessage | undefined {
  const candidate = chunk.candidates?.[0];
  if (candidate?.content?.parts && candidate.content.parts.length > 0) {
    return convertFromGeminiResponse(chunk);
  }
  return undefined;
}
