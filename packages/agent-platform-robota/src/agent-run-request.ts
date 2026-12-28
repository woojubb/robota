import { z } from 'zod';

import { builtinSchema } from './agent-profile.js';
import {
  DEFAULT_MODEL_CALLS,
  APPROVAL_MODES,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  MAX_MCP_SERVERS,
  MAX_MODEL_CALLS,
  MAX_RUN_INPUT_CHARS,
  MAX_RUN_INSTRUCTIONS_CHARS,
  MAX_RUN_OUTPUT_TOKENS,
  MAX_TOOLS,
  MAX_TOOL_SCHEMA_CHARS,
  MAX_WEB_PAGES,
  MAX_WEB_SEARCHES,
  MAX_WITHHELD_WORDS,
  MAX_WITHHELD_WORD_CHARS,
  type IAgentRunRequest,
} from './contract/agent-run.js';
import { validBrowserCapture } from './contract/browser.js';
import { isHttpsUrl } from './mcp-connection.js';

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SERVER_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const serverName = z
  .string()
  .regex(SERVER_NAME, 'a lowercase letter, then lowercase letters, digits or -, at most 32');

const toolList = z.array(z.string().min(1).max(128)).min(1).max(128).optional();

const mcpServerSchema = z
  .object({
    name: serverName,
    url: z.string().refine(isHttpsUrl, 'an https URL'),
    headers: z.record(z.string(), z.string()).optional(),
    allowedTools: toolList,
    requireApproval: z.enum(APPROVAL_MODES).optional(),
    requireApprovalFor: toolList,
    skipApprovalFor: toolList,
  })
  .strict();

const toolSchema = z
  .object({
    name: z
      .string()
      .regex(TOOL_NAME, 'a letter, then letters, digits, _ or -, at most 64')
      .refine((name) => !name.includes('__'), 'no "__", which names MCP tools'),
    description: z.string().min(1).max(1_024),
    parameters: z
      .record(z.string(), z.unknown())
      .refine((schema) => schema.type === 'object', 'a JSON Schema with "type": "object"')
      .refine(
        (schema) => JSON.stringify(schema).length <= MAX_TOOL_SCHEMA_CHARS,
        `at most ${MAX_TOOL_SCHEMA_CHARS} characters`,
      ),
  })
  .strict();

const messageSchema = z
  .object({ role: z.enum(['user', 'assistant']), content: z.string().min(1) })
  .strict();

const webSchema = z
  .object({
    browser: z.boolean().optional(),
    browserVision: z.boolean().optional(),
    compareClick: z.boolean().optional(),
    searches: z.number().int().min(0).max(MAX_WEB_SEARCHES).optional(),
    pages: z.number().int().min(0).max(MAX_WEB_PAGES).optional(),
    withhold: z
      .array(z.string().min(1).max(MAX_WITHHELD_WORD_CHARS))
      .max(MAX_WITHHELD_WORDS)
      .optional(),
  })
  .strict();

export const requestSchema: z.ZodType<IAgentRunRequest> = z
  .object({
    input: z.string().min(1).max(MAX_RUN_INPUT_CHARS),
    visualInput: z
      .object({ jpeg: z.string(), width: z.number(), height: z.number() })
      .strict()
      .refine(validBrowserCapture, 'a bounded JPEG matching its declared dimensions')
      .optional(),
    instructions: z.string().min(1).max(MAX_RUN_INSTRUCTIONS_CHARS).optional(),
    history: z
      .array(messageSchema)
      .max(MAX_HISTORY_MESSAGES)
      .refine(
        (messages) =>
          messages.reduce((sum, { content }) => sum + content.length, 0) <= MAX_HISTORY_CHARS,
        `at most ${MAX_HISTORY_CHARS} characters in all`,
      )
      .optional(),
    tools: z
      .array(toolSchema)
      .max(MAX_TOOLS)
      .refine(
        (tools) => new Set(tools.map((tool) => tool.name)).size === tools.length,
        'tool names must be unique',
      )
      .optional(),
    mcpServers: z
      .array(mcpServerSchema)
      .max(MAX_MCP_SERVERS)
      .refine(
        (servers) => new Set(servers.map((server) => server.name)).size === servers.length,
        'server names must be unique',
      )
      .optional(),
    connections: z
      .array(serverName)
      .max(MAX_MCP_SERVERS)
      .refine((names) => new Set(names).size === names.length, 'connection names must be unique')
      .optional(),
    web: webSchema.optional(),
    agentProfile: serverName.optional(),
    builtins: builtinSchema.optional(),
    model: z.string().min(1).max(120).optional(),
    maxModelCalls: z.number().int().min(1).max(MAX_MODEL_CALLS).optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_RUN_OUTPUT_TOKENS).optional(),
  })
  .strict();

/** Defaults that do not depend on the host's models, profiles or connections. */
export function runDefaults(request: IAgentRunRequest) {
  return {
    tools: request.tools ?? [],
    mcpServers: request.mcpServers ?? [],
    connections: request.connections ?? [],
    maxModelCalls: request.maxModelCalls ?? DEFAULT_MODEL_CALLS,
  };
}
