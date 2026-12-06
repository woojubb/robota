import {
  DomainError,
  ExecutionError,
  type ICapability,
  type ICapabilityContext,
  type ICapabilityOffer,
  type IConnectionKind,
  type IConnectionSecret,
} from '@robota-sdk/agent-platform';

/**
 * The `mcp` connection kind: a remote MCP server (Streamable HTTP) a project defines once and its agent
 * runs use by name. The address, the allowed tools and the approval mode are public; the headers that
 * carry the server's credential are the connection's secrets, so they are never shown again and never
 * travel in a run's request.
 */
/**
 * A remote MCP server (Streamable HTTP) whose tools the agent may use. `headers` carry its credential;
 * they are stored with the run and never shown. The agent sees each tool as `<name>__<tool>`.
 */
export interface IAgentMcpServer {
  name: string;
  url: string;
  headers?: Record<string, string>;
  /** Only these of the server's tools; all of them when absent. */
  allowedTools?: string[];
  /** `always`: each call waits for the caller to approve it. `never` (default): calls run at once. */
  requireApproval?: 'always' | 'never';
}

export const MCP_CONNECTION_KIND = 'mcp';
export const MAX_MCP_HEADERS = 8;
export const MAX_MCP_ALLOWED_TOOLS = 128;

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

export function isHttpsUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 2_048 &&
    URL.canParse(value) &&
    new URL(value).protocol === 'https:'
  );
}

/** Validates request headers sent to an MCP server, whether stored as secrets or sent inline. */
export function checkMcpHeaders(headers: Record<string, string>, root: string): void {
  const names = Object.keys(headers);
  if (names.length > MAX_MCP_HEADERS)
    throw new DomainError('invalid_request', `${root}: at most ${MAX_MCP_HEADERS} headers`);
  for (const name of names) {
    if (!HEADER_NAME.test(name))
      throw new DomainError('invalid_request', `${root}.${name}: a header name`);
    if (headers[name]!.length > 4_096)
      throw new DomainError('invalid_request', `${root}.${name}: at most 4096 characters`);
  }
}

function allowedToolsOf(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const list =
    typeof value === 'string'
      ? value
          .split(/[\s,]+/)
          .map((entry) => entry.trim())
          .filter(Boolean)
      : value;
  if (
    !Array.isArray(list) ||
    list.length > MAX_MCP_ALLOWED_TOOLS ||
    list.some((entry) => typeof entry !== 'string' || entry.length === 0 || entry.length > 128)
  ) {
    throw new DomainError(
      'invalid_request',
      `config.allowedTools: at most ${MAX_MCP_ALLOWED_TOOLS} tool names`,
    );
  }
  return list.length > 0 ? [...new Set(list as string[])] : undefined;
}

export const mcpConnectionKind: IConnectionKind = {
  kind: MCP_CONNECTION_KIND,
  describe: () => ({
    title: 'MCP server',
    description:
      'A remote MCP server (Streamable HTTP) whose tools agent runs may use. Runs name it in `connections`; the platform connects to it and calls its tools itself.',
    fields: [
      {
        key: 'url',
        label: 'Server URL',
        type: 'url',
        required: true,
        help: 'The Streamable HTTP endpoint, over https.',
      },
      {
        key: 'allowedTools',
        label: 'Allowed tools',
        type: 'list',
        help: 'Only these tools are offered to the agent. Leave empty for all of them.',
      },
      {
        key: 'requireApproval',
        label: 'Approval',
        type: 'choice',
        choices: ['never', 'always'],
        help: 'With always, the run asks its caller to approve each call before it is made.',
      },
    ],
    secrets: {
      label: 'Headers',
      help: 'Request headers sent only to this server, such as its credential. Stored write-only.',
      example: 'authorization',
    },
  }),
  normalize(config, secrets) {
    const known = new Set(['url', 'allowedTools', 'requireApproval']);
    const extra = Object.keys(config).find((key) => !known.has(key));
    if (extra) throw new DomainError('invalid_request', `config.${extra}: not a field of mcp`);
    if (!isHttpsUrl(config.url))
      throw new DomainError('invalid_request', 'config.url: an https URL');
    const approval = config.requireApproval ?? 'never';
    if (approval !== 'never' && approval !== 'always')
      throw new DomainError('invalid_request', 'config.requireApproval: never or always');
    const allowedTools = allowedToolsOf(config.allowedTools);
    if (secrets) checkMcpHeaders(secrets, 'secrets');
    return {
      config: {
        url: config.url,
        requireApproval: approval,
        ...(allowedTools ? { allowedTools } : {}),
      },
      ...(secrets ? { secrets } : {}),
    };
  },
};

/** The MCP server a stored `mcp` connection describes, as an agent run connects to it. */
export function mcpServerOf(connection: IConnectionSecret): IAgentMcpServer {
  const { url, allowedTools, requireApproval } = connection.config as {
    url: string;
    allowedTools?: string[];
    requireApproval?: 'always' | 'never';
  };
  return {
    name: connection.name,
    url,
    ...(Object.keys(connection.secrets).length > 0 ? { headers: connection.secrets } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(requireApproval ? { requireApproval } : {}),
  };
}

/** Refuses a request that names a connection the project lacks or one of another kind. */
export function checkMcpConnections(
  names: readonly string[],
  context: ICapabilityContext,
  root: string,
): void {
  for (const name of names) {
    const found = context.connections.find((entry) => entry.name === name);
    if (!found)
      throw new DomainError('invalid_request', `${root}: the project has no connection "${name}"`);
    if (found.kind !== MCP_CONNECTION_KIND)
      throw new DomainError('invalid_request', `${root}: "${name}" is not an MCP server`);
  }
}

/** Resolves stored connections for a segment; one deleted since the run was submitted fails the run. */
export async function resolveMcpConnections(
  names: readonly string[],
  read: (name: string) => Promise<IConnectionSecret | undefined>,
): Promise<IAgentMcpServer[]> {
  const servers: IAgentMcpServer[] = [];
  for (const name of names) {
    const connection = await read(name);
    if (!connection || connection.kind !== MCP_CONNECTION_KIND) {
      throw new ExecutionError('failed', `The project no longer has the MCP server "${name}"`, {
        reason: 'agent.run/connection-missing',
      });
    }
    servers.push(mcpServerOf(connection));
  }
  return servers;
}

/**
 * `mcp.tools@1` connects to one of the project's MCP servers and lists the tools an agent would be
 * offered from it, so a connection can be tested before a run depends on it. A unit is one listing.
 */
export const MCP_TOOLS = 'mcp.tools@1';

export interface IMcpToolsRequest {
  connection: string;
}

export interface IMcpToolsResult {
  server: string;
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
}

export function createMcpToolsCapability(): ICapability<IMcpToolsRequest> {
  return {
    id: MCP_TOOLS,
    unit: 'listing',
    normalize(raw, context) {
      const body = raw as Partial<IMcpToolsRequest> | null;
      const keys = body && typeof body === 'object' ? Object.keys(body) : [];
      if (
        !body ||
        typeof body.connection !== 'string' ||
        keys.some((key) => key !== 'connection')
      ) {
        throw new DomainError('invalid_request', 'connection: the name of an MCP connection');
      }
      checkMcpConnections([body.connection], context, 'connection');
      return { connection: body.connection };
    },
    describe: () => ({
      connectionKinds: [MCP_CONNECTION_KIND],
      example: { connection: 'catalog' },
    }),
  };
}

/** `mcp.tools@1` as a gateway offers it when the executor runs elsewhere. */
export function mcpToolsOffer(isAvailable: () => boolean): ICapabilityOffer {
  return {
    capability: createMcpToolsCapability() as ICapabilityOffer['capability'],
    isAvailable,
  };
}
