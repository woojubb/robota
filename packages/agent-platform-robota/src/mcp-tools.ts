import {
  createStreamableHttpAdapter,
  isMCPToolVisibleToModel,
  openMcpSession,
  type IMCPHttpEgress,
  type IMCPSession,
  type IMCPToolCallResult,
} from '@robota-sdk/agent-mcp';

import {
  ExecutionError,
  type ICapabilityExecutor,
  type IExecutionContext,
  type IRunRef,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import { MAX_TOOL_OUTPUT_CHARS, type IAgentMcpServer } from './agent-run.js';
import { watchConsent } from './consent.js';
import { mcpToolIndex } from './contract/mcp-tools.js';
import { egressFetch } from './egress-fetch.js';
import {
  MCP_TOOLS,
  PROJECT_ID_HEADER,
  RUN_ID_HEADER,
  needsApproval,
  resolveMcpConnections,
  type IMcpToolsRequest,
  type IMcpToolsResult,
} from './mcp-connection.js';
import { offeredParameters, type IParameterRefusal } from './tool-parameters.js';

/** A tool the executor calls itself, on one of the run's MCP servers. */
export interface IHostedTool {
  /** As the agent sees it: `<server>__<tool>`. */
  name: string;
  server: string;
  toolName: string;
  /** Fingerprint of the admitted endpoint, independent of rotating credentials. */
  destination: string;
  description: string;
  parameters: Record<string, unknown>;
  requireApproval: boolean;
}

export interface IHostedTools {
  tools: IHostedTool[];
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }>;
  close(): Promise<void>;
}

const TIMEOUTS = { startupMs: 10_000, perCallMs: 30_000 };
const MAX_TOOLS_PER_SERVER = 64;
const MAX_DESCRIPTION_CHARS = 1_024;
/** Of the places a note names; the others it counts. */
const MAX_NAMED_CHARS = 230;
/** Of one server tool's schema, which goes to the model with every call. */
const MAX_SCHEMA_CHARS = 65_536;
const MAX_ARGUMENT_CHARS = 64;

/**
 * Connects to each MCP server the run names and lists its tools, for one segment. Connections go
 * through `egress`, which decides which destinations may be reached (a Node host refuses loopback,
 * private ranges and metadata addresses). A server that cannot be reached fails the segment by name;
 * its URL and headers never appear in what the caller sees.
 */
export async function connectMcpServers(
  servers: readonly IAgentMcpServer[],
  egress: IMCPHttpEgress,
  signal: AbortSignal,
  run: IRunRef,
  /** Told when a server refuses a request for want of scope (`403 insufficient_scope`). */
  onScopeChallenge?: (server: string, scope: string) => void,
): Promise<IHostedTools> {
  const sessions = new Map<string, IMCPSession>();
  const tools: IHostedTool[] = [];
  const close = async () => {
    await Promise.all(
      [...sessions.values()].map((session) => session.close().catch(() => undefined)),
    );
  };
  try {
    for (const server of servers) {
      // One adapter per server, so a refusal is reported under the name of the server that made it,
      // even when two servers share an address.
      const adapter = createStreamableHttpAdapter({
        egress: onScopeChallenge
          ? watchScopeChallenges(egress, server.name, onScopeChallenge)
          : egress,
      });
      const admission = await adapter.admit({
        url: server.url,
        // The run's identity replaces any robota- header, so none stored or inline can stand in for it.
        headers: {
          ...Object.fromEntries(
            Object.entries(server.headers ?? {}).filter(
              ([name]) => !name.toLowerCase().startsWith('robota-'),
            ),
          ),
          [RUN_ID_HEADER]: run.runId,
          [PROJECT_ID_HEADER]: run.projectId,
        },
      });
      if (!admission.ok) {
        // The egress names the host and what it resolved to; on the executor's network that would let
        // a caller map internal names, so only the server's own name goes back.
        throw new ExecutionError(
          'failed',
          `MCP server "${server.name}" is not a destination this platform may reach`,
          { reason: 'agent.run/mcp-refused' },
        );
      }
      let session: IMCPSession;
      try {
        session = await openMcpSession({
          serverId: server.name,
          transport: adapter.construct(admission.admitted),
          clientInfo: { name: 'robota-agent-run', version: '1' },
          timeouts: TIMEOUTS,
          signal,
        });
      } catch {
        if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
        throw new ExecutionError('failed', `Could not connect to MCP server "${server.name}"`, {
          reason: 'agent.run/mcp-unavailable',
        });
      }
      sessions.set(server.name, session);
      const discovery = await session
        .discover({ maxPages: 4, perRequestTimeoutMs: TIMEOUTS.perCallMs, signal })
        .catch(() => {
          if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
          throw new ExecutionError(
            'failed',
            `Could not list the tools of MCP server "${server.name}"`,
            {
              reason: 'agent.run/mcp-unavailable',
            },
          );
        });
      const allowed = server.allowedTools ? new Set(server.allowedTools) : undefined;
      const eligible = discovery.tools.items.slice(0, MAX_TOOLS_PER_SERVER)
        .filter((tool) => !allowed || allowed.has(tool.name));
      const index = mcpToolIndex(server.name, eligible);
      if (!index)
        throw new ExecutionError('failed', `MCP server "${server.name}" has ambiguous tool names`, {
          reason: 'agent.run/mcp-refused',
        });
      const digest = await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(admission.admitted.url.href),
      );
      const destination = btoa(String.fromCharCode(...new Uint8Array(digest)));
      for (const [name, tool] of index) {
        if (!isMCPToolVisibleToModel(tool)) continue;
        const { parameters, refused } = serverParameters(
          tool.inputSchema as Record<string, unknown>,
        );
        const note = notShown(refused);
        const description = tool.description ?? `${tool.name} on ${server.name}`;
        tools.push({
          name,
          server: server.name,
          toolName: tool.name,
          destination,
          description: `${description.slice(0, MAX_DESCRIPTION_CHARS - note.length)}${note}`,
          parameters,
          requireApproval: needsApproval(server, tool.name, tool.annotations),
        });
      }
    }
  } catch (error) {
    await close();
    throw error;
  }
  return {
    tools,
    async call(name, args, callSignal) {
      const tool = tools.find((entry) => entry.name === name);
      const session = tool && sessions.get(tool.server);
      if (!tool || !session) return { text: `There is no tool named "${name}".`, isError: true };
      try {
        const result = await session.callTool(tool.toolName, args as never, {
          signal: callSignal,
          timeoutMs: TIMEOUTS.perCallMs,
        });
        return { text: resultText(result), isError: result.isError };
      } catch {
        if (callSignal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
        return { text: `The call to ${tool.toolName} on ${tool.server} failed.`, isError: true };
      }
    },
    close,
  };
}

/**
 * The arguments of a server's tool as the agent is told of them. One too large to hand on keeps the names
 * of its arguments, which a server's answer to a wrong call can explain.
 */
function serverParameters(schema: Record<string, unknown>): ReturnType<typeof offeredParameters> {
  const declared = { ...schema, type: 'object' };
  if (JSON.stringify(declared).length <= MAX_SCHEMA_CHARS) return offeredParameters(declared);
  const { properties, required } = schema;
  const names = new Set(
    Object.keys(properties ?? {}).filter((name) => name.length <= MAX_ARGUMENT_CHARS),
  );
  const { parameters } = offeredParameters({
    type: 'object',
    properties: Object.fromEntries([...names].map((name) => [name, true])),
    ...(Array.isArray(required) ? { required: required.filter((name) => names.has(name)) } : {}),
  });
  const reason = `they are longer than ${MAX_SCHEMA_CHARS} characters`;
  const shown = Object.keys(parameters.properties ?? {}).length;
  const leftOut =
    shown < Object.keys(properties ?? {}).length
      ? `all but the names of the first ${shown}`
      : 'all but their names';
  return { parameters, refused: [{ path: '', reason, leftOut }] };
}

/**
 * A server's tool cannot be refused for how its arguments are described, so it is offered with what can
 * be told of them, and its description says what is left out.
 */
function notShown(refused: readonly IParameterRefusal[]): string {
  const left = refused.flatMap(({ leftOut }) =>
    leftOut === undefined ? [] : [leftOut || 'the whole'],
  );
  const [first, ...others] = left;
  if (first === undefined) return '';
  let named = first;
  let unnamed = others.length;
  for (const place of others) {
    if (named.length + place.length > MAX_NAMED_CHARS) break;
    named += `, ${place}`;
    unnamed -= 1;
  }
  const more = unnamed > 0 ? `, and ${unnamed} more` : '';
  return `\n\nSchema note: not shown of its arguments: ${named}${more}.`;
}

/** What a tool returned, as the agent reads it: its text parts, or its structured result as JSON. */
function resultText(result: IMCPToolCallResult): string {
  const texts = result.content
    .map((item) => {
      const value = item as { type?: unknown; text?: unknown };
      return value.type === 'text' && typeof value.text === 'string'
        ? value.text
        : JSON.stringify(item);
    })
    .filter((text) => text !== '');
  const text =
    texts.length > 0 ? texts.join('\n') : JSON.stringify(result.structuredContent ?? null);
  return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}…` : text;
}

/** `mcp.tools@1`: connects to the named connection through the host's egress and lists its tools. */
export class McpToolsExecutor implements ICapabilityExecutor<IMcpToolsRequest, IMcpToolsResult> {
  readonly capability = MCP_TOOLS;

  constructor(private readonly egress: (() => IMCPHttpEgress) | undefined) {}

  isAvailable(): boolean {
    return this.egress !== undefined;
  }

  async execute(
    request: IMcpToolsRequest,
    signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<IMcpToolsResult>> {
    if (!this.egress)
      throw new ExecutionError('unavailable', 'This executor cannot reach MCP servers', {
        reason: 'agent.run/mcp-unsupported',
      });
    const granted = new Map<string, string>();
    const [server] = await resolveMcpConnections(
      [request.connection],
      context,
      egressFetch(this.egress),
      granted,
    );
    const consent = watchConsent(context, granted);
    let hosted: IHostedTools;
    try {
      hosted = await connectMcpServers(
        [server!],
        this.egress(),
        signal,
        context.run,
        (name, scope) => consent.onScopeChallenge(name, scope),
      );
    } catch (error) {
      throw (await consent.failure()) ?? error;
    }
    await hosted.close();
    return {
      result: {
        server: request.connection,
        tools: hosted.tools.map((tool) => ({
          name: tool.toolName,
          description: tool.description,
          parameters: tool.parameters,
        })),
      },
      usage: { units: 1, detail: {}, status: 'reported' },
    };
  }
}

/**
 * An egress for one server that reports the scope it asks for when it refuses a request with
 * `403` and `error="insufficient_scope"`, as the MCP authorization spec's step-up flow describes.
 */
function watchScopeChallenges(
  egress: IMCPHttpEgress,
  server: string,
  report: (server: string, scope: string) => void,
): IMCPHttpEgress {
  return {
    admit: (url) => egress.admit(url),
    open: (endpoint) => {
      const carrier = egress.open(endpoint);
      return {
        signal: carrier.signal,
        close: () => carrier.close(),
        fetch: async (input, init) => {
          const response = await carrier.fetch(input, init);
          if (response.status === 403) {
            const header = response.headers.get('www-authenticate') ?? '';
            const scope = /scope="([^"]*)"/.exec(header)?.[1];
            if (/error="insufficient_scope"/.test(header) && scope) report(server, scope);
          }
          return response;
        },
      };
    },
  };
}
