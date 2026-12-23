import type {
  IOpenAIJsonSchemaDefinition,
  IOpenAIResponsesReasoningOptions,
  TOpenAIProviderOptionValue,
} from './types';
import type { IToolSchema } from '@robota-sdk/agent-core';

export type TOpenAIResponsesInputRole = 'user' | 'assistant' | 'system' | 'developer';

export interface IOpenAIResponsesInputTextContent {
  type: 'input_text';
  text: string;
}

export interface IOpenAIResponsesInputImageContent {
  type: 'input_image';
  image_url: string;
  detail?: 'auto' | 'low' | 'high';
}

export type TOpenAIResponsesInputContent =
  IOpenAIResponsesInputTextContent | IOpenAIResponsesInputImageContent;

export interface IOpenAIResponsesMessageInput {
  type?: 'message';
  role: TOpenAIResponsesInputRole;
  content: string | TOpenAIResponsesInputContent[];
}

export interface IOpenAIResponsesFunctionCallInput {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

export interface IOpenAIResponsesFunctionCallOutputInput {
  type: 'function_call_output';
  call_id: string;
  output: string | TOpenAIResponsesInputContent[];
}

export type TOpenAIResponsesInputItem =
  | IOpenAIResponsesMessageInput
  | IOpenAIResponsesFunctionCallInput
  | IOpenAIResponsesFunctionCallOutputInput
  // A reply's own items go back as they came.
  | TOpenAIResponsesOutputItem;

export interface IOpenAIResponsesFunctionTool {
  type: 'function';
  name: string;
  parameters: IToolSchema['parameters'];
  strict: boolean | null;
  description?: string;
}

/** OpenAI's hosted search tool: the model decides when to search, and OpenAI runs it. */
export interface IOpenAIResponsesWebSearchTool {
  type: 'web_search';
}

export type TOpenAIResponsesTool = IOpenAIResponsesFunctionTool | IOpenAIResponsesWebSearchTool;

export interface IOpenAIResponsesTextFormatText {
  type: 'text';
}

export interface IOpenAIResponsesTextFormatJsonObject {
  type: 'json_object';
}

export interface IOpenAIResponsesTextFormatJsonSchema extends IOpenAIJsonSchemaDefinition {
  type: 'json_schema';
  schema: Record<string, TOpenAIProviderOptionValue>;
}

export type TOpenAIResponsesTextFormat =
  | IOpenAIResponsesTextFormatText
  | IOpenAIResponsesTextFormatJsonObject
  | IOpenAIResponsesTextFormatJsonSchema;

export interface IOpenAIResponsesTextConfig {
  format: TOpenAIResponsesTextFormat;
}

export interface IOpenAIResponsesRequestBase {
  model: string;
  parallel_tool_calls?: boolean;
  input: TOpenAIResponsesInputItem[];
  tools?: TOpenAIResponsesTool[];
  tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; name: string };
  text?: IOpenAIResponsesTextConfig;
  temperature?: number;
  max_output_tokens?: number;
  reasoning?: IOpenAIResponsesReasoningOptions;
  include?: 'reasoning.encrypted_content'[];
  store?: boolean;
}

export interface IOpenAIResponsesRequestNonStreaming extends IOpenAIResponsesRequestBase {
  stream?: false;
}

export interface IOpenAIResponsesRequestStreaming extends IOpenAIResponsesRequestBase {
  stream: true;
}

export interface IOpenAIResponsesTextOutputContent {
  type: 'output_text' | 'text';
  text: string;
  /** Sources of the text; a hosted web search adds `url_citation` entries. */
  annotations?: Array<{ type: string; url?: string; title?: string }>;
}

export interface IOpenAIResponsesRefusalOutputContent {
  type: 'refusal';
  refusal: string;
}

export type TOpenAIResponsesOutputContent =
  IOpenAIResponsesTextOutputContent | IOpenAIResponsesRefusalOutputContent;

export interface IOpenAIResponsesMessageOutputItem {
  type: 'message';
  role?: 'assistant';
  content: TOpenAIResponsesOutputContent[];
}

export interface IOpenAIResponsesFunctionCallOutputItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
  id?: string;
  status?: string;
}

export interface IOpenAIResponsesReasoningOutputItem {
  type: 'reasoning';
  summary?: Array<{ text?: string }>;
  encrypted_content?: string;
}

/** One step of a hosted web search; only a `search` action is a search, the others read a found page. */
export interface IOpenAIResponsesWebSearchCallOutputItem {
  type: 'web_search_call';
  id?: string;
  status?: string;
  action?: { type?: string; query?: string };
}

export interface IOpenAIResponsesGenericOutputItem {
  type: string;
  id?: string;
  status?: string;
}

export type TOpenAIResponsesOutputItem =
  | IOpenAIResponsesMessageOutputItem
  | IOpenAIResponsesFunctionCallOutputItem
  | IOpenAIResponsesReasoningOutputItem
  | IOpenAIResponsesWebSearchCallOutputItem
  | IOpenAIResponsesGenericOutputItem;

export interface IOpenAIResponsesUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  /** The parts of `input_tokens` served from the prompt cache and written to it; they never overlap. */
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
}

export interface IOpenAIResponsesErrorBody {
  message?: string;
}

export interface IOpenAIResponsesResponse {
  id?: string;
  model?: string;
  output_text?: string;
  output?: TOpenAIResponsesOutputItem[];
  usage?: IOpenAIResponsesUsage;
  status?: string;
  error?: IOpenAIResponsesErrorBody | null;
  /** The response says whether it was stored; an unstored one leaves nothing to find later. */
  store?: boolean;
}

export interface IOpenAIResponsesTextDeltaEvent {
  type: 'response.output_text.delta';
  delta: string;
}

/**
 * A reasoning item's summary is streamed in parts, each announced by this event before its text.
 * `item_id` and `summary_index` name the part; a stream that omits them cannot be told apart.
 */
export interface IOpenAIResponsesReasoningSummaryPartAddedEvent {
  type: 'response.reasoning_summary_part.added';
  item_id?: string;
  summary_index?: number;
}

/**
 * Text of a reasoning summary part. The API streams it only when the request asked for a summary
 * (`reasoning.summary`); it is never part of the reply text.
 */
export interface IOpenAIResponsesReasoningSummaryTextDeltaEvent {
  type: 'response.reasoning_summary_text.delta';
  item_id?: string;
  summary_index?: number;
  delta: string;
}

export interface IOpenAIResponsesCompletedEvent {
  type: 'response.completed';
  response: IOpenAIResponsesResponse;
}

export interface IOpenAIResponsesOutputItemDoneEvent {
  type: 'response.output_item.done';
  item: TOpenAIResponsesOutputItem;
}

export interface IOpenAIResponsesErrorEvent {
  type: 'response.error' | 'response.failed' | 'response.incomplete';
  message?: string;
  error?: IOpenAIResponsesErrorBody;
  response?: IOpenAIResponsesResponse;
}

export type TOpenAIResponsesStreamEvent =
  | IOpenAIResponsesTextDeltaEvent
  | IOpenAIResponsesReasoningSummaryPartAddedEvent
  | IOpenAIResponsesReasoningSummaryTextDeltaEvent
  | IOpenAIResponsesCompletedEvent
  | IOpenAIResponsesOutputItemDoneEvent
  | IOpenAIResponsesErrorEvent;
