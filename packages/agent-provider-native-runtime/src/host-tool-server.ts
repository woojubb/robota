import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { IToolExecutionResult } from '@robota-sdk/agent-core';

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

/** How a tool result reads to the model: the same text the host history keeps for it. */
export function toolResultText(result: IToolExecutionResult): { text: string; isError: boolean } {
  const rendered = (value: unknown): string =>
    typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
  if (result.success) return { text: rendered(result.result), isError: false };
  const detail = result.result === undefined ? '' : `\n${rendered(result.result)}`;
  return { text: `Error: ${result.error ?? 'the tool failed'}${detail}`, isError: true };
}

/**
 * The in-process server that exposes the host's tools to the native runtime. It advertises each
 * host schema unchanged (no schema conversion) and hands every call to `handle`, which owns
 * identity checks and returns only a settled host result.
 */
export function createHostToolServer(
  mapping: IToolNameMapping,
  version: string,
  handle: (call: IHostToolCall) => Promise<CallToolResult>,
): McpServer {
  const server = new McpServer(
    { name: HOST_TOOL_SERVER_NAME, version },
    { capabilities: { tools: {} } },
  );
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: mapping.entries.map((entry) => ({
      name: entry.server,
      description: entry.schema.description,
      // The host schema is already JSON Schema for an object; it is sent as it is.
      inputSchema: { ...structuredClone(entry.schema.parameters), type: 'object' as const },
    })),
  }));
  server.server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    handle({
      serverName: request.params.name,
      arguments: request.params.arguments ?? {},
      requestCallId: request.params._meta?.[NATIVE_CALL_ID_META_KEY],
      handlerCallId: extra._meta?.[NATIVE_CALL_ID_META_KEY],
    }),
  );
  return server;
}
