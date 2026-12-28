import {
  DomainError,
  type ICapability,
  type ICapabilityContext,
  type ICapabilityOffer,
} from '@robota-sdk/agent-platform';
import { z } from 'zod';
import { builtinSchema, selectionOf } from './agent-profile.js';

import {
  AGENT_RUN,
  AGENT_PROFILE_KIND,
  BROWSER_CLICK,
  BROWSER_TOOL_NAMES,
  DAILY_FORTUNE,
  WEATHER_FORECAST,
  WEATHER_OBSERVATION,
  APPROVAL_MODES,
  DEFAULT_MODEL_CALLS,
  DEFAULT_WEB_PAGES,
  DEFAULT_WEB_SEARCHES,
  MAX_DECLINE_REASON_CHARS,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  MAX_MCP_SERVERS,
  MAX_MODEL_CALLS,
  MAX_RUN_INPUT_CHARS,
  MAX_RUN_INSTRUCTIONS_CHARS,
  MAX_RUN_OUTPUT_TOKENS,
  MAX_TOOLS,
  MAX_TOOL_OUTPUT_CHARS,
  MAX_TOOL_SCHEMA_CHARS,
  MAX_WEB_PAGES,
  MAX_WEB_SEARCHES,
  MAX_WITHHELD_WORDS,
  MAX_WITHHELD_WORD_CHARS,
  READ_PAGE,
  WEB_SEARCH,
  outputText,
  type IAgentMcpServer,
  type IAgentRunAction,
  type IAgentRunAnswer,
  type IAgentRunRequest,
  type IAgentRunWeb,
  type IAgentTool,
} from './contract/agent-run.js';
import { validBrowserCapture } from './contract/browser.js';
import { AGENT_RUN_LANDING, agentRunGuide } from './guides.js';
import {
  MCP_CONNECTION_KIND,
  checkApprovalLists,
  checkMcpConnections,
  checkMcpHeaders,
  isHttpsUrl,
} from './mcp-connection.js';
import { refuse } from './refuse.js';
import { offeredParameters } from './tool-parameters.js';

export * from './contract/agent-run.js';

/** The request after normalization: the model and the bounds are always resolved. */
export interface IAgentRunRunRequest extends IAgentRunRequest {
  model: string;
  tools: IAgentTool[];
  mcpServers: IAgentMcpServer[];
  connections: string[];
  web?: IAgentRunWeb & { searches: number; pages: number };
  maxModelCalls: number;
}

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

const requestSchema: z.ZodType<IAgentRunRequest> = z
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

export interface IAgentRunOptions {
  models: string[];
  defaultModel: string;
  /**
   * Who may ask for `web` or send `visualInput`: the projects an operator made. Absent: the deployment offers it to nobody. A
   * search costs money no unit counts, and its words go to another company.
   */
  web?: 'operator-projects';
  /** The executor has a city forecast port. */
  forecast?: boolean;
  /** The executor has a current observation port. */
  observation?: boolean;
}

function operatorAccess(options: IAgentRunOptions, context: ICapabilityContext): boolean {
  return options.web === 'operator-projects' && context.ownerId === undefined;
}

function checkVisualInput(
  request: IAgentRunRequest,
  options: IAgentRunOptions,
  context: ICapabilityContext,
): void {
  if (!request.visualInput) return;
  if (!operatorAccess(options, context))
    throw new DomainError('invalid_request', 'visualInput: this project may not send screenshots');
  if (
    !request.input.trim() ||
    request.maxModelCalls !== 1 ||
    request.history?.length ||
    request.tools?.length ||
    request.mcpServers?.length ||
    request.connections?.length ||
    request.web ||
    request.builtins ||
    request.agentProfile
  )
    throw new DomainError(
      'invalid_request',
      'visualInput: provide one question with maxModelCalls set to 1, without history or tools',
    );
}

/** Completes a request's `web`, or refuses it for a project that may not have it. */
function webOf(
  web: IAgentRunWeb | undefined,
  tools: readonly IAgentTool[],
  options: IAgentRunOptions,
  context: ICapabilityContext,
): Pick<IAgentRunRunRequest, 'web'> {
  if (!web) return {};
  if (!operatorAccess(options, context))
    throw new DomainError('invalid_request', 'web: this project may not look things up on the web');
  if (web.browserVision && (!web.browser || web.pages === 0))
    throw new DomainError(
      'invalid_request',
      'web.browserVision requires browser access and a positive page limit',
    );
  if (web.compareClick && (!web.browserVision || (web.pages ?? DEFAULT_WEB_PAGES) < 2))
    throw new DomainError(
      'invalid_request',
      'web.compareClick requires browser vision and at least two pages',
    );
  const reserved = [WEB_SEARCH, READ_PAGE];
  if (web.browser) {
    for (const name of BROWSER_TOOL_NAMES)
      if (name !== BROWSER_CLICK || web.browserVision) reserved.push(name);
  }
  const clash = tools.find(({ name }) => reserved.includes(name));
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
      checkVisualInput(parsed.data, options, context);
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
      const { tools = [], web: _web, builtins: _builtins, ...rest } = parsed.data;
      const { web, builtins } = selectionOf(parsed.data, context);
      if (builtins?.weather && !options.forecast && !options.observation)
        throw new DomainError('invalid_request', 'City weather is unavailable here');
      for (const { name } of tools) {
        if (
          (builtins?.weather && (name === WEATHER_FORECAST || name === WEATHER_OBSERVATION)) ||
          (builtins?.dailyFortune && name === DAILY_FORTUNE)
        )
          throw new DomainError(
            'invalid_request',
            'tools: a name conflicts with a selected built-in',
          );
      }
      return {
        ...rest,
        ...webOf(web, tools, options, context),
        ...(builtins ? { builtins } : {}),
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
      agentProfileKind: AGENT_PROFILE_KIND,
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
