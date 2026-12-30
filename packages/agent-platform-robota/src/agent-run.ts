import {
  DomainError,
  type ICapability,
  type ICapabilityContext,
  type ICapabilityOffer,
} from '@robota-sdk/agent-platform';
import { z } from 'zod';
import { requestSchema, runDefaults } from './agent-run-request.js';
import {
  checkedProjectWebLimits,
  type IProjectWebLimits,
  projectWebFor,
  projectWebGrants,
  selectionOf,
  type IProjectWeb,
} from './agent-profile.js';

import {
  AGENT_RUN,
  AGENT_PROFILE_KIND,
  BROWSER_CLICK,
  BROWSER_TOOL_NAMES,
  DAILY_FORTUNE,
  WEATHER_FORECAST,
  WEATHER_OBSERVATION,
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
  MAX_WEB_PAGES,
  MAX_WEB_SEARCHES,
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
import {
  MCP_CONNECTION_KIND,
  checkApprovalLists,
  checkMcpConnections,
  checkMcpHeaders,
} from './mcp-connection.js';
import { refuse } from './refuse.js';
import { offeredParameters } from './tool-parameters.js';

export * from './contract/agent-run.js';
export type { IProjectWebLimits } from './agent-profile.js';

/** The request after normalization: the model and the bounds are always resolved. */
export interface IAgentRunRunRequest extends IAgentRunRequest {
  model: string;
  tools: IAgentTool[];
  mcpServers: IAgentMcpServer[];
  connections: string[];
  web?: IAgentRunWeb & { searches: number; pages: number };
  /** Server-only grant. An older executor must never see it as unrestricted operator web access. */
  projectWeb?: IProjectWeb;
  maxModelCalls: number;
}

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
  /** The deployment hosts web tools and permits operator projects to send visual input. */
  web?: 'operator-projects';
  /** Extend hosted web tools to consenting member profiles. Visual access stays operator-only. */
  projectWeb?: IProjectWebLimits;
  /** A remote executor may not report its browser. Only an explicit false rules it out. */
  browserConfigured?: boolean;
  /** Trusted caller permission at admission. Never derived from a model or profile. */
  allowTestBrowser?: boolean;
  /** The executor has a city forecast port. */
  forecast?: boolean;
  /** The executor has a current observation port. */
  observation?: boolean;
}

function webRestriction(options: IAgentRunOptions, scope: Pick<ICapabilityContext, 'ownerId'>) {
  if (scope.ownerId !== undefined && !options.projectWeb) return 'project_restricted';
  return options.web === 'operator-projects' ? undefined : 'deployment_disabled';
}

function browserRestriction(options: IAgentRunOptions) {
  if (options.browserConfigured === undefined) return 'not_reported';
  return options.browserConfigured ? undefined : 'deployment_disabled';
}

function denyWeb(reason: string): never {
  throw new DomainError('forbidden', 'web: this project may not look things up on the web', {
    reason,
  });
}

function checkVisualInput(
  request: IAgentRunRequest,
  options: IAgentRunOptions,
  context: ICapabilityContext,
): void {
  if (!request.visualInput) return;
  if (context.ownerId !== undefined || options.web !== 'operator-projects')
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
  profile?: string,
): Pick<IAgentRunRunRequest, 'web' | 'projectWeb'> {
  if (!web) return {};
  if (web.browserHost) {
    if (context.ownerId !== undefined || profile) denyWeb('project_restricted');
    if (!web.browser || web.pages === 0)
      throw new DomainError('invalid_request', 'web.browserHost requires a browser and pages');
  }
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
  const reason = webRestriction(options, context);
  if (reason) denyWeb(reason);
  if (context.ownerId !== undefined) {
    if (!options.projectWeb || web.browserVision || web.compareClick) denyWeb('project_restricted');
    const projectWeb = projectWebFor(context, web, options.projectWeb, profile);
    if (!projectWeb) denyWeb('project_restricted');
    const disabled = browserRestriction(options);
    if (projectWeb.browser && disabled) denyWeb(disabled);
    return { projectWeb };
  }
  const { searches = DEFAULT_WEB_SEARCHES, pages = DEFAULT_WEB_PAGES } = web;
  // Never set the managed browser bit for a test run. Older executors only understand that bit.
  return { web: { ...web, searches, pages, ...(web.browserHost ? { browser: false } : {}) } };
}

export function createAgentRunCapability(
  config: IAgentRunOptions,
): ICapability<IAgentRunRunRequest> {
  const options = { ...config, projectWeb: checkedProjectWebLimits(config.projectWeb) };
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
      const { mcpServers, connections, tools, maxModelCalls } = runDefaults(parsed.data);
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
      const { web: _web, builtins: _builtins, ...rest } = parsed.data;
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
        ...webOf(web, tools, options, context, parsed.data.agentProfile),
        ...(builtins ? { builtins } : {}),
        model,
        tools,
        mcpServers,
        connections,
        maxModelCalls,
      };
    },
    check({ tools, web }, context) {
      if (web?.browserHost && (!options.allowTestBrowser || context.ownerId !== undefined))
        denyWeb('project_restricted');
      // A renderer can be removed after a run was accepted. Its original proof must still normalize.
      if (web?.browser && browserRestriction(options) === 'deployment_disabled')
        throw new DomainError('forbidden', 'web.browser: this deployment has no browser', {
          reason: 'deployment_disabled',
        });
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
    describeAccess(scope, available) {
      const reason = available ? webRestriction(options, scope) : 'capability_unavailable';
      const member = scope.ownerId !== undefined;
      const grants =
        member && !reason && options.projectWeb ? projectWebGrants(scope, options.projectWeb) : [];
      const restriction = (tool: 'searches' | 'pages' | 'browser') =>
        reason ??
        (member && !grants.some((grant) => grant[tool]) ? 'project_restricted' : undefined);
      const bounds = (tool: 'searches' | 'pages', defaultPerRun: number, maxPerRun: number) => {
        const refusal = restriction(tool);
        if (refusal) return { allowed: false, reason: refusal, defaultPerRun: 0, maxPerRun: 0 };
        if (member && options.projectWeb) {
          const limit = options.projectWeb[tool];
          return { allowed: true, defaultPerRun: limit, maxPerRun: limit };
        }
        return { allowed: true, defaultPerRun, maxPerRun };
      };
      const browserReason = restriction('browser') ?? browserRestriction(options);
      return {
        web: {
          search: bounds('searches', DEFAULT_WEB_SEARCHES, MAX_WEB_SEARCHES),
          readPage: bounds('pages', DEFAULT_WEB_PAGES, MAX_WEB_PAGES),
          browser: browserReason ? { allowed: false, reason: browserReason } : { allowed: true },
        },
      };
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
