import {
  createStreamableHttpAdapter,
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

import { MAX_TOOL_OUTPUT_CHARS } from './agent-run.js';
import { egressFetch } from './egress-fetch.js';
import {
  MCP_TOOLS,
  PROJECT_ID_HEADER,
  RUN_ID_HEADER,
  needsApproval,
  resolveMcpConnections,
  type IAgentMcpServer,
  type IMcpToolsRequest,
  type IMcpToolsResult,
} from './mcp-connection.js';

/** A tool the executor calls itself, on one of the run's MCP servers. */
export interface IHostedTool {
  /** As the agent sees it: `<server>__<tool>`. */
  name: string;
  server: string;
  toolName: string;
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
const PUBLIC_NAME = /[^A-Za-z0-9_-]/g;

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
): Promise<IHostedTools> {
  const adapter = createStreamableHttpAdapter({ egress });
  const sessions = new Map<string, IMCPSession>();
  const tools: IHostedTool[] = [];
  const close = async () => {
    await Promise.all(
      [...sessions.values()].map((session) => session.close().catch(() => undefined)),
    );
  };
  try {
    for (const server of servers) {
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
      for (const tool of discovery.tools.items.slice(0, MAX_TOOLS_PER_SERVER)) {
        if (allowed && !allowed.has(tool.name)) continue;
        const name = `${server.name}__${tool.name}`.replace(PUBLIC_NAME, '_').slice(0, 64);
        if (tools.some((entry) => entry.name === name)) continue;
        tools.push({
          name,
          server: server.name,
          toolName: tool.name,
          description: (tool.description ?? `${tool.name} on ${server.name}`).slice(0, 1_024),
          parameters: { type: 'object', ...(tool.inputSchema as Record<string, unknown>) },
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
    const [server] = await resolveMcpConnections(
      [request.connection],
      context,
      egressFetch(this.egress),
    );
    const hosted = await connectMcpServers([server!], this.egress(), signal, context.run);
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
