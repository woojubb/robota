import {
  DomainError,
  ExecutionError,
  type ICapability,
  type ICapabilityContext,
  type ICapabilityOffer,
  type IConnectionKind,
  type IConnectionSecret,
  type IExecutionContext,
} from '@robota-sdk/agent-platform';

import {
  MCP_SIGN_IN,
  OAUTH_SECRET,
  mcpSignIn,
  oauthAccessToken,
  type IMcpSignInOptions,
} from './mcp-oauth.js';

/**
 * Which calls on an MCP server wait for the caller's approval, judged from what the server declares about
 * each tool: `destructive` (the default) asks for tools that may destroy or overwrite, `changes` for every
 * tool not declared read-only, `always` for every call and `never` for none. A tool that declares nothing
 * counts as one that changes and may destroy, as MCP defines it.
 */
export const APPROVAL_MODES = ['destructive', 'changes', 'always', 'never'] as const;
export type TApprovalMode = (typeof APPROVAL_MODES)[number];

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
  requireApproval?: TApprovalMode;
  /** Tools that always wait for approval, whatever the mode and the server's declarations. */
  requireApprovalFor?: string[];
  /** Tools that never wait for approval, whatever the mode and the server's declarations. */
  skipApprovalFor?: string[];
}

/** What a server declares about a tool's effect, as far as approval needs it. */
export interface IToolEffectHints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/**
 * Whether a call to `tool` waits for approval. The project's own lists win over the mode, and the mode
 * reads the server's hints, which are the server's claims about its own tools.
 */
export function needsApproval(
  server: Pick<IAgentMcpServer, 'requireApproval' | 'requireApprovalFor' | 'skipApprovalFor'>,
  tool: string,
  hints: IToolEffectHints | undefined,
): boolean {
  if (server.requireApprovalFor?.includes(tool)) return true;
  if (server.skipApprovalFor?.includes(tool)) return false;
  const readOnly = hints?.readOnlyHint === true;
  switch (server.requireApproval ?? 'destructive') {
    case 'never':
      return false;
    case 'always':
      return true;
    case 'changes':
      return !readOnly;
    case 'destructive':
      return !readOnly && hints?.destructiveHint !== false;
  }
}

/** Refuses a tool named in both approval lists, where neither list could win. */
export function checkApprovalLists(
  server: Pick<IAgentMcpServer, 'requireApprovalFor' | 'skipApprovalFor'>,
  root: string,
): void {
  const both = server.requireApprovalFor?.find((tool) => server.skipApprovalFor?.includes(tool));
  if (both !== undefined) {
    throw new DomainError(
      'invalid_request',
      `${root}: "${both}" cannot both require and skip approval`,
    );
  }
}

export const MCP_CONNECTION_KIND = 'mcp';
export const MAX_MCP_HEADERS = 8;
export const MAX_MCP_ALLOWED_TOOLS = 128;

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Sent with every request to an MCP server: the run and project a call belongs to, so the server can
 * tell, through its own records of the runs it started, on whose behalf it is asked. No stored or inline
 * header may use these names.
 */
export const RUN_ID_HEADER = 'robota-run-id';
export const PROJECT_ID_HEADER = 'robota-project-id';
const RESERVED_HEADER_PREFIX = 'robota-';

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
    if (name.toLowerCase().startsWith(RESERVED_HEADER_PREFIX))
      throw new DomainError(
        'invalid_request',
        `${root}.${name}: robota- headers are the platform's`,
      );
    if (headers[name]!.length > 4_096)
      throw new DomainError('invalid_request', `${root}.${name}: at most 4096 characters`);
  }
}

function toolListOf(value: unknown, field: string): string[] | undefined {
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
      `config.${field}: at most ${MAX_MCP_ALLOWED_TOOLS} tool names`,
    );
  }
  return list.length > 0 ? [...new Set(list as string[])] : undefined;
}

export const MCP_AUTH_MODES = ['headers', 'oauth'] as const;

/**
 * The `mcp` kind. With `signIn`, a connection whose `auth` is `oauth` gets its tokens by a person
 * signing in through the server's authorization server; without it, only headers authenticate.
 */
export function createMcpConnectionKind(
  options: { signIn?: IMcpSignInOptions } = {},
): IConnectionKind {
  return {
    ...mcpConnectionKind,
    ...(options.signIn ? { signIn: mcpSignIn(options.signIn) } : {}),
  };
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
        key: 'auth',
        label: 'Sign-in',
        type: 'choice',
        choices: [...MCP_AUTH_MODES],
        help: 'headers: the headers below are the credential. oauth: save, then press Sign in to authorize through the server; the platform keeps and refreshes the tokens.',
      },
      {
        key: 'clientId',
        label: 'Client id',
        type: 'text',
        help: "For oauth: a client id the server issued to this platform, if it asks for one. Leave empty to be known by the platform's client metadata document or to register.",
      },
      {
        key: 'scope',
        label: 'Scope',
        type: 'text',
        help: 'For oauth: the scopes to ask for, space-separated. Leave empty for what the server advertises.',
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
        choices: [...APPROVAL_MODES],
        help: 'Which calls wait for the caller to approve them: destructive asks for tools that may destroy or overwrite, changes for every tool not declared read-only, always for every call, never for none. A tool that declares nothing counts as destructive.',
      },
      {
        key: 'requireApprovalFor',
        label: 'Always ask for',
        type: 'list',
        help: 'Tools that always wait for approval, whatever the server declares.',
      },
      {
        key: 'skipApprovalFor',
        label: 'Never ask for',
        type: 'list',
        help: 'Tools that never wait for approval, whatever the server declares.',
      },
    ],
    secrets: {
      label: 'Headers',
      help: 'Request headers sent only to this server, such as its credential. For oauth, only oauth_client_secret: the secret issued with the client id. Stored write-only.',
      example: 'authorization',
    },
  }),
  normalize(config, secrets) {
    const known = new Set([
      'url',
      'auth',
      'scope',
      'clientId',
      'allowedTools',
      'requireApproval',
      'requireApprovalFor',
      'skipApprovalFor',
    ]);
    const extra = Object.keys(config).find((key) => !known.has(key));
    if (extra) throw new DomainError('invalid_request', `config.${extra}: not a field of mcp`);
    if (!isHttpsUrl(config.url))
      throw new DomainError('invalid_request', 'config.url: an https URL');
    const approval = config.requireApproval ?? 'destructive';
    if (!(APPROVAL_MODES as readonly unknown[]).includes(approval))
      throw new DomainError(
        'invalid_request',
        `config.requireApproval: ${APPROVAL_MODES.join(', ')}`,
      );
    const auth = config.auth ?? 'headers';
    if (!(MCP_AUTH_MODES as readonly unknown[]).includes(auth))
      throw new DomainError('invalid_request', 'config.auth: headers or oauth');
    const scope = typeof config.scope === 'string' ? config.scope.trim() : '';
    if (config.scope !== undefined && (typeof config.scope !== 'string' || scope.length > 512))
      throw new DomainError('invalid_request', 'config.scope: at most 512 characters of text');
    if (auth !== 'oauth' && scope)
      throw new DomainError('invalid_request', 'config.scope: only for oauth');
    const clientId = typeof config.clientId === 'string' ? config.clientId.trim() : '';
    if (
      config.clientId !== undefined &&
      (typeof config.clientId !== 'string' || clientId.length > 2_048)
    )
      throw new DomainError('invalid_request', 'config.clientId: at most 2048 characters of text');
    if (auth !== 'oauth' && clientId)
      throw new DomainError('invalid_request', 'config.clientId: only for oauth');
    // A signed-in connection's tokens come from signing in, never from a form; the one secret a form
    // stores is the client secret issued with the client id.
    if (auth === 'oauth' && secrets) {
      const names = Object.keys(secrets);
      if (names.some((key) => key !== OAUTH_SECRET.clientSecret))
        throw new DomainError(
          'invalid_request',
          `secrets: an oauth connection gets its tokens by signing in and stores only ${OAUTH_SECRET.clientSecret}`,
        );
      const clientSecret = secrets[OAUTH_SECRET.clientSecret];
      if (clientSecret !== undefined && !clientId)
        throw new DomainError(
          'invalid_request',
          `secrets.${OAUTH_SECRET.clientSecret}: only with config.clientId`,
        );
      if (clientSecret !== undefined && (clientSecret.length === 0 || clientSecret.length > 2_048))
        throw new DomainError(
          'invalid_request',
          `secrets.${OAUTH_SECRET.clientSecret}: 1 to 2048 characters`,
        );
    }
    const allowedTools = toolListOf(config.allowedTools, 'allowedTools');
    const requireApprovalFor = toolListOf(config.requireApprovalFor, 'requireApprovalFor');
    const skipApprovalFor = toolListOf(config.skipApprovalFor, 'skipApprovalFor');
    checkApprovalLists({ requireApprovalFor, skipApprovalFor }, 'config');
    if (secrets && auth !== 'oauth') checkMcpHeaders(secrets, 'secrets');
    return {
      config: {
        url: config.url,
        ...(auth === 'oauth'
          ? { auth, ...(scope ? { scope } : {}), ...(clientId ? { clientId } : {}) }
          : {}),
        requireApproval: approval,
        ...(allowedTools ? { allowedTools } : {}),
        ...(requireApprovalFor ? { requireApprovalFor } : {}),
        ...(skipApprovalFor ? { skipApprovalFor } : {}),
      },
      ...(secrets ? { secrets } : {}),
    };
  },
};

/**
 * The MCP server a stored `mcp` connection describes, as an agent run connects to it: with its header
 * secrets, or with the access token of a signed-in connection.
 */
export function mcpServerOf(connection: IConnectionSecret, accessToken?: string): IAgentMcpServer {
  const { url, allowedTools, requireApproval, requireApprovalFor, skipApprovalFor } =
    connection.config as Omit<IAgentMcpServer, 'name' | 'headers'>;
  // Only header-shaped secrets are headers: a signed-in connection's tokens never are.
  const headers = accessToken
    ? { authorization: `Bearer ${accessToken}` }
    : Object.fromEntries(
        Object.entries(connection.secrets).filter(([name]) => HEADER_NAME.test(name)),
      );
  return {
    name: connection.name,
    url,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(requireApproval ? { requireApproval } : {}),
    ...(requireApprovalFor ? { requireApprovalFor } : {}),
    ...(skipApprovalFor ? { skipApprovalFor } : {}),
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
  context: Pick<
    IExecutionContext,
    'connection' | 'saveConnectionSecrets' | 'claimConnectionRenewal'
  >,
  /** How a signed-in connection's tokens are refreshed; without it an expired token fails the run. */
  send?: typeof fetch,
  /** Filled with each signed-in connection's granted scopes, for step-up consent. */
  granted?: Map<string, string>,
): Promise<IAgentMcpServer[]> {
  const servers: IAgentMcpServer[] = [];
  for (const name of names) {
    const connection = await context.connection(name);
    if (!connection || connection.kind !== MCP_CONNECTION_KIND) {
      throw new ExecutionError('failed', `The project no longer has the MCP server "${name}"`, {
        reason: 'agent.run/connection-missing',
      });
    }
    if (connection.config.auth === 'oauth') {
      servers.push(mcpServerOf(connection, await oauthAccessToken(connection, context, send)));
      granted?.set(name, connection.secrets[OAUTH_SECRET.scope] ?? '');
    } else servers.push(mcpServerOf(connection));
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

/**
 * `mcp.sign-in@1` finishes signing in a connection whose client id was issued with a secret: the
 * gateway that received the code may not read the stored secret, so it submits this run, whose executor
 * exchanges the code for tokens. A unit is one exchange.
 */
export interface IMcpSignInRequest {
  connection: string;
}

export function createMcpSignInCapability(): ICapability<IMcpSignInRequest> {
  return {
    id: MCP_SIGN_IN,
    unit: 'exchange',
    normalize(raw, context) {
      const body = raw as Partial<IMcpSignInRequest> | null;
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
    // No `connectionKinds`: it is submitted by a sign-in's return, not offered as a connection's test.
    describe: () => ({ example: { connection: 'catalog' } }),
  };
}

/** `mcp.sign-in@1` as a gateway offers it when the executor runs elsewhere. */
export function mcpSignInOffer(isAvailable: () => boolean): ICapabilityOffer {
  return {
    capability: createMcpSignInCapability() as ICapabilityOffer['capability'],
    isAvailable,
  };
}
