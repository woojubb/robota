import {
  DomainError,
  type ICapability,
  type ICapabilityContext,
  type ICapabilityOffer,
} from '@robota-sdk/agent-platform';
import { z } from 'zod';

import { AGENT_RUN_LANDING, agentRunGuide } from './guides.js';
import {
  APPROVAL_MODES,
  MCP_CONNECTION_KIND,
  checkApprovalLists,
  checkMcpConnections,
  checkMcpHeaders,
  isHttpsUrl,
  type IAgentMcpServer,
} from './mcp-connection.js';
import { refuse } from './refuse.js';
import { offeredParameters } from './tool-parameters.js';
import { READ_PAGE, WEB_SEARCH, type IWebSource } from './web-access.js';

export type { IWebSource } from './web-access.js';

/**
 * An agent run: the model reasons, calls tools, reads their results and goes on until it answers. Two
 * kinds of tools: the caller's own functions, which the run waits (`requires_action`) for the caller's
 * server to run and answer, and the tools of remote MCP servers the caller names, which the executor
 * calls itself (or, for a tool that needs approval, after the caller approves each call). An MCP
 * server is either one of the project's `mcp` connections, named in `connections`, or given inline.
 * With `web` the executor also lets the agent search the web and read pages.
 * A unit is one token, summed over every model call of the run.
 */
export const AGENT_RUN = 'agent.run@1';
export const MAX_RUN_INPUT_CHARS = 32_768;
export const MAX_RUN_INSTRUCTIONS_CHARS = 16_384;
export const MAX_HISTORY_MESSAGES = 100;
/** Of all its messages together. */
export const MAX_HISTORY_CHARS = 32_768;
export const MAX_TOOLS = 32;
export const MAX_TOOL_SCHEMA_CHARS = 16_384;
export const MAX_TOOL_OUTPUT_CHARS = 32_768;
export const MAX_MODEL_CALLS = 24;
export const DEFAULT_MODEL_CALLS = 12;
export const MAX_RUN_OUTPUT_TOKENS = 4_096;
export const MAX_MCP_SERVERS = 5;
export const DEFAULT_WEB_SEARCHES = 3;
export const MAX_WEB_SEARCHES = 8;
export const DEFAULT_WEB_PAGES = 2;
export const MAX_WEB_PAGES = 5;
export const MAX_WITHHELD_WORDS = 600;
export const MAX_WITHHELD_WORD_CHARS = 64;

export interface IAgentTool {
  name: string;
  description: string;
  /**
   * A JSON Schema object describing the tool's arguments. One with a part that no model could be told of
   * is refused, so a tool that was taken is always offered.
   */
  parameters: Record<string, unknown>;
}

/** Something a person or the agent said before this run, as the caller keeps it. */
export interface IAgentRunMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** What the agent may look up. Both numbers hold for the whole run, waits included; 0 leaves one out. */
export interface IAgentRunWeb {
  searches?: number;
  pages?: number;
  /**
   * Words that must not leave with a search, such as the person's name and address. A search that holds
   * one, an email address or a phone number is not sent, and the agent is told so. "Kim" is not in
   * "kimchi": only a script that does not show where a name ends, such as Korean, is searched inside
   * longer words.
   */
  withhold?: string[];
}

export interface IAgentRunRequest {
  input: string;
  instructions?: string;
  /**
   * What was said before `input`, in order, whoever began. With `previousRunId` it is what was said
   * since that run.
   */
  history?: IAgentRunMessage[];
  tools?: IAgentTool[];
  mcpServers?: IAgentMcpServer[];
  /** The project's `mcp` connections this run may use, by name; their credentials stay in the project. */
  connections?: string[];
  web?: IAgentRunWeb;
  model?: string;
  /** The most model calls this run may make; each answer to a tool call costs one more. */
  maxModelCalls?: number;
  /** The most tokens one model call may write. */
  maxOutputTokens?: number;
}

/** The request after normalization: the model and the bounds are always resolved. */
export interface IAgentRunRunRequest extends IAgentRunRequest {
  model: string;
  tools: IAgentTool[];
  mcpServers: IAgentMcpServer[];
  connections: string[];
  web?: IAgentRunWeb & { searches: number; pages: number };
  maxModelCalls: number;
}

/**
 * A call the run asks its caller about: run a function tool and answer with its output, or, for an MCP
 * tool on a server that requires approval (`server` is set), answer whether to make the call.
 */
export interface IAgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  server?: string;
}

/** What a waiting agent run asks: run these tools and answer with their results. */
export interface IAgentRunAction {
  toolCalls: IAgentToolCall[];
}

/** The answer to one asked call: a function tool's output, or the decision on an MCP call. */
export type IAgentToolResult =
  | {
      toolCallId: string;
      /** Text, or any JSON value, which the agent reads as JSON. */
      output: unknown;
      /** The tool failed; the output says why, and the agent may try another way. */
      isError?: boolean;
    }
  | {
      toolCallId: string;
      approve: boolean;
      /** Why a call was declined, which the agent reads; only with `approve: false`. */
      reason?: string;
    };

/** The caller's answer: one result for every tool call the run asked, by id. */
export interface IAgentRunAnswer {
  toolResults: IAgentToolResult[];
}

/** The public record of a run, appended while it works. */
export type TAgentStep =
  | { type: 'message'; text: string }
  | {
      type: 'tool_call';
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      /** The MCP server whose tool it is; absent for the caller's function tools. */
      server?: string;
    }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      output: string;
      isError?: boolean;
      server?: string;
      /** The pages a `web_search` or `read_page` result came from. */
      sources?: IWebSource[];
    };

export interface IAgentRunResult {
  /**
   * Everything the agent said in this run, in order, a blank line between texts: also what it wrote
   * beside its tool calls. Each text alone is a `message` step.
   */
  output: string;
  /** Model calls this run made. */
  modelCalls: number;
  /** True when the last text reached `maxOutputTokens` and stops there; absent when it is whole. */
  cut?: boolean;
}

export const MAX_DECLINE_REASON_CHARS = 500;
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
    searches: z.number().int().min(0).max(MAX_WEB_SEARCHES).optional(),
    pages: z.number().int().min(0).max(MAX_WEB_PAGES).optional(),
    withhold: z
      .array(z.string().min(1).max(MAX_WITHHELD_WORD_CHARS))
      .max(MAX_WITHHELD_WORDS)
      .optional(),
  })
  .strict();

const requestSchema: z.ZodType<IAgentRunRequest> = z
  .object({
    input: z.string().min(1).max(MAX_RUN_INPUT_CHARS),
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
    model: z.string().min(1).max(120).optional(),
    maxModelCalls: z.number().int().min(1).max(MAX_MODEL_CALLS).optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_RUN_OUTPUT_TOKENS).optional(),
  })
  .strict();

const outputField = z
  .unknown()
  .refine((value) => value !== undefined, 'required')
  .refine(
    (value) => outputText(value).length <= MAX_TOOL_OUTPUT_CHARS,
    `at most ${MAX_TOOL_OUTPUT_CHARS} characters`,
  );
const answerSchema = z
  .object({
    toolResults: z
      .array(
        z.union([
          z
            .object({
              toolCallId: z.string().min(1).max(128),
              output: outputField,
              isError: z.boolean().optional(),
            })
            .strict(),
          z
            .object({
              toolCallId: z.string().min(1).max(128),
              approve: z.boolean(),
              reason: z.string().min(1).max(MAX_DECLINE_REASON_CHARS).optional(),
            })
            .strict()
            .refine((result) => result.approve === false || result.reason === undefined, {
              message: 'a reason goes with a declined call only',
            }),
        ]),
      )
      .min(1),
  })
  .strict();

/** A tool output as the agent reads it: text as is, anything else as JSON. */
export function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

export interface IAgentRunOptions {
  models: string[];
  defaultModel: string;
  /**
   * Who may ask for `web`: the projects an operator made. Absent: the deployment offers it to nobody. A
   * search costs money no unit counts, and its words go to another company.
   */
  web?: 'operator-projects';
}

/** Completes a request's `web`, or refuses it for a project that may not have it. */
function webOf(
  web: IAgentRunWeb | undefined,
  tools: readonly IAgentTool[],
  options: IAgentRunOptions,
  context: ICapabilityContext,
): Pick<IAgentRunRunRequest, 'web'> {
  if (!web) return {};
  if (options.web !== 'operator-projects' || context.ownerId !== undefined)
    throw new DomainError('invalid_request', 'web: this project may not look things up on the web');
  const clash = tools.find(({ name }) => name === WEB_SEARCH || name === READ_PAGE);
  if (clash)
    throw new DomainError(
      'invalid_request',
      `tools: "${clash.name}" is the name of a tool that web brings`,
    );
  const { searches = DEFAULT_WEB_SEARCHES, pages = DEFAULT_WEB_PAGES } = web;
  return { web: { ...web, searches, pages } };
}

export function createAgentRunCapability(
  options: IAgentRunOptions,
): ICapability<IAgentRunRunRequest> {
  if (!options.models.includes(options.defaultModel)) {
    throw new Error('The default model must be one of the offered models');
  }
  return {
    id: AGENT_RUN,
    unit: 'token',
    normalize(raw: unknown, context): IAgentRunRunRequest {
      const parsed = requestSchema.safeParse(raw);
      if (!parsed.success) refuse(parsed.error.issues[0]);
      const mcpServers = parsed.data.mcpServers ?? [];
      const connections = parsed.data.connections ?? [];
      mcpServers.forEach((server, index) => {
        if (server.headers) checkMcpHeaders(server.headers, `mcpServers.${index}.headers`);
        checkApprovalLists(server, `mcpServers.${index}`);
      });
      if (mcpServers.length + connections.length > MAX_MCP_SERVERS)
        throw new DomainError('invalid_request', `at most ${MAX_MCP_SERVERS} MCP servers in all`);
      const clash = connections.find((name) => mcpServers.some((server) => server.name === name));
      if (clash)
        throw new DomainError(
          'invalid_request',
          `connections: "${clash}" is also an inline server`,
        );
      checkMcpConnections(connections, context, 'connections');
      const model = parsed.data.model ?? options.defaultModel;
      if (!options.models.includes(model)) {
        throw new DomainError('invalid_request', `model: ${model} is not offered`);
      }
      const { web, tools = [], ...rest } = parsed.data;
      return {
        ...rest,
        ...webOf(web, tools, options, context),
        model,
        tools,
        mcpServers,
        connections,
        maxModelCalls: parsed.data.maxModelCalls ?? DEFAULT_MODEL_CALLS,
      };
    },
    check({ tools }) {
      tools.forEach(({ name, parameters }, index) => {
        const [first] = offeredParameters(parameters).refused;
        if (!first) return;
        const place = ['tools', index, 'parameters', ...(first.path ? [first.path] : [])];
        throw new DomainError(
          'invalid_request',
          `${place.join('.')}: tool "${name}": ${first.reason}`,
        );
      });
    },
    normalizeAnswer(raw: unknown, asked: unknown): IAgentRunAnswer {
      const parsed = answerSchema.safeParse(raw);
      if (!parsed.success) refuse(parsed.error.issues[0], 'answer');
      const calls = (asked as IAgentRunAction).toolCalls ?? [];
      const pending = new Set(calls.map((call) => call.id));
      const answered = parsed.data.toolResults.map((result) => result.toolCallId);
      for (const result of parsed.data.toolResults) {
        const call = calls.find((entry) => entry.id === result.toolCallId);
        if (call && (call.server !== undefined) !== 'approve' in result) {
          throw new DomainError(
            'invalid_request',
            call.server !== undefined
              ? `answer.toolResults: ${call.id} is an MCP call; answer it with { toolCallId, approve }`
              : `answer.toolResults: ${call.id} is a function call; answer it with { toolCallId, output }`,
          );
        }
      }
      const missing = [...pending].filter((id) => !answered.includes(id));
      const unknown = answered.filter((id) => !pending.has(id));
      if (missing.length > 0 || unknown.length > 0 || answered.length !== pending.size) {
        throw new DomainError(
          'invalid_request',
          `answer.toolResults: answer each asked tool call exactly once (${[...pending].join(', ')})`,
        );
      }
      return parsed.data as IAgentRunAnswer;
    },
    describe: () => ({
      models: options.models,
      defaultModel: options.defaultModel,
      maxInputChars: MAX_RUN_INPUT_CHARS,
      maxInstructionsChars: MAX_RUN_INSTRUCTIONS_CHARS,
      maxHistoryMessages: MAX_HISTORY_MESSAGES,
      maxHistoryChars: MAX_HISTORY_CHARS,
      maxTools: MAX_TOOLS,
      maxMcpServers: MAX_MCP_SERVERS,
      connectionKinds: [MCP_CONNECTION_KIND],
      maxModelCalls: MAX_MODEL_CALLS,
      maxOutputTokens: MAX_RUN_OUTPUT_TOKENS,
      continues: true,
      required: ['input'],
      landing: AGENT_RUN_LANDING,
      guide: agentRunGuide({
        defaultModelCalls: DEFAULT_MODEL_CALLS,
        maxModelCalls: MAX_MODEL_CALLS,
      }),
      example: {
        input: 'What is the weather in Seoul, and should I take an umbrella?',
        instructions: 'You are a concise assistant. Use the tools when they help.',
        tools: [
          {
            name: 'get_weather',
            description: 'Current weather for a city.',
            parameters: {
              type: 'object',
              properties: { city: { type: 'string', description: 'City name' } },
              required: ['city'],
            },
          },
        ],
      },
    }),
  };
}

/**
 * `agent.run@1` as a gateway offers it when the executor runs elsewhere: the gateway needs only to know
 * whether an executor with a credential is configured.
 */
export function agentRunOffer(
  options: IAgentRunOptions,
  isAvailable: () => boolean,
): ICapabilityOffer {
  return {
    capability: createAgentRunCapability(options) as ICapabilityOffer['capability'],
    isAvailable,
  };
}
