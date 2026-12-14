import { nonVisualObservationText } from '@robota-sdk/agent-core';

import type { IManagedToolReceipt, TUniversalMessagePart } from '@robota-sdk/agent-core';

import type {
  IToolServerInstance,
  IToolServerModule,
  IToolServerResult,
  TToolServerContent,
} from './native-sdk.js';
import { HOST_TOOL_SERVER_NAME, type IToolNameMapping } from './tool-name-mapping.js';

/**
 * The metadata key under which the pinned executable sends the model's tool-use id with each
 * in-process tool call. It is an observed property of that executable, not a documented contract,
 * so its absence fails the turn rather than falling back to matching calls by name.
 */
export const NATIVE_CALL_ID_META_KEY = 'claudecode/toolUseId';

export interface IHostToolCall {
  readonly serverName: string;
  readonly arguments: unknown;
  /** The native call id the request carried, if any. */
  readonly requestCallId: unknown;
  /** The native call id the handler context carried, if any. */
  readonly handlerCallId: unknown;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * One part of the committed observation as the native runtime reads it. Text and inline images go
 * across as they are; every other part becomes the same text the host's model-step providers state
 * for it, and a URI is never fetched.
 */
function contentOf(part: TUniversalMessagePart): TToolServerContent {
  if (part.type === 'text') return { type: 'text', text: part.text };
  if (part.type === 'image_inline')
    return { type: 'image', data: part.data, mimeType: part.mimeType };
  if (part.type === 'image_uri')
    return {
      type: 'text',
      text: `Image reference (not fetched): ${JSON.stringify({ uri: part.uri, mimeType: part.mimeType })}`,
    };
  return { type: 'text', text: nonVisualObservationText(part) ?? 'Unsupported observation' };
}

/**
 * What the model reads for one settled call: the tool message the host committed, parts included,
 * so the native runtime sees what the host's own history holds for the call, attribution and all.
 */
export function observedResult(observation: IManagedToolReceipt['observation']): IToolServerResult {
  const { content, parts, isError } = observation;
  // Parts sit beside the message text, as the host's model-step providers state them: the text
  // leads unless a text part already carries it.
  const carried = parts?.some((part) => part.type === 'text' && part.text === content) ?? false;
  const blocks = [
    ...(content !== '' && !carried ? [{ type: 'text' as const, text: content }] : []),
    ...(parts ?? []).map(contentOf),
  ];
  return { isError, content: blocks.length > 0 ? blocks : [{ type: 'text', text: content }] };
}

/**
 * The in-process server that exposes the host's tools to the native runtime, built from the install
 * root's own tool-server library. It advertises each host schema unchanged (no schema conversion)
 * and hands every call to `handle`, which owns identity checks and returns only a settled result.
 */
export function createHostToolServer(
  library: IToolServerModule,
  mapping: IToolNameMapping,
  version: string,
  handle: (call: IHostToolCall) => Promise<IToolServerResult>,
): IToolServerInstance {
  const server = new library.McpServer(
    { name: HOST_TOOL_SERVER_NAME, version },
    { capabilities: { tools: {} } },
  );
  server.server.setRequestHandler(library.ListToolsRequestSchema, () => ({
    tools: mapping.entries.map((entry) => ({
      name: entry.server,
      description: entry.schema.description,
      // The host schema is already JSON Schema for an object; it is sent as it is.
      inputSchema: { ...structuredClone(entry.schema.parameters), type: 'object' },
    })),
  }));
  server.server.setRequestHandler(library.CallToolRequestSchema, (request, extra) => {
    const params = record(record(request)?.['params']) ?? {};
    return handle({
      serverName: typeof params['name'] === 'string' ? params['name'] : '',
      arguments: params['arguments'] ?? {},
      requestCallId: record(params['_meta'])?.[NATIVE_CALL_ID_META_KEY],
      handlerCallId: record(record(extra)?.['_meta'])?.[NATIVE_CALL_ID_META_KEY],
    });
  });
  return server;
}
