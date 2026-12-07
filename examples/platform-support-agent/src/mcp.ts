/**
 * The shop's MCP server: its public catalog and policies as tools any MCP client can call, here the
 * agent on the Robota platform. It speaks the Streamable HTTP transport in its simplest form (one JSON
 * reply per JSON-RPC request, no session), and only to a client presenting a credential it accepts:
 * the shop's MCP token, or an access token from the shop's authorization server. A refusal says where
 * that server is, so a client can sign in.
 */
import { STOCK_SCOPE } from './oauth.js';
import { CATALOG_TOOLS, runTool, type IReturnStore } from './shop.js';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'kiln-catalog', version: '1.0.0' };
const INSTRUCTIONS =
  'Kiln & Co. catalog: search products, read one product with its stock, and read the shop policies.';

interface IRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export async function serveMcp(
  request: Request,
  deps: {
    token: string;
    today: Date;
    returns: IReturnStore;
    /** The scopes of a bearer value that is an access token of the shop's authorization server. */
    accessTokenScopes?: (value: string) => Promise<string[] | undefined>;
    /** The `WWW-Authenticate` value of a refusal, naming the authorization server. */
    challenge?: string;
    /** The `WWW-Authenticate` value of a refusal for want of these scopes. */
    insufficientScope?: (needed: readonly string[]) => string;
  },
): Promise<Response> {
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const presented = bearer(request);
  // The shop's own token may do everything; an access token, what its scopes allow.
  const scopes =
    deps.token !== '' && (await sameSecret(presented, deps.token))
      ? undefined
      : presented !== ''
        ? ((await deps.accessTokenScopes?.(presented)) ?? null)
        : null;
  if (scopes === null) {
    const refusal = rpcError(null, -32001, 'Unauthorized', 401);
    if (deps.challenge)
      refusal.headers.set(
        'www-authenticate',
        presented ? `${deps.challenge}, error="invalid_token"` : deps.challenge,
      );
    return refusal;
  }
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return rpcError(null, -32700, 'Parse error', 400);
  }
  const messages = Array.isArray(body) ? body : [body];
  // Stock levels need the stock scope: the whole request is refused, as the MCP step-up flow expects.
  const needsStock = messages.some(
    (message) =>
      (message as IRpcRequest).method === 'tools/call' &&
      ((message as IRpcRequest).params as { name?: unknown } | undefined)?.name === 'get_product',
  );
  if (scopes && needsStock && !scopes.includes(STOCK_SCOPE)) {
    const refusal = rpcError(null, -32001, 'Insufficient scope', 403);
    if (deps.insufficientScope)
      refusal.headers.set('www-authenticate', deps.insufficientScope([...scopes, STOCK_SCOPE]));
    return refusal;
  }
  const replies = [];
  for (const message of messages) {
    const reply = await handle(message as IRpcRequest, deps);
    if (reply) replies.push(reply);
  }
  // Notifications alone get no body, as the transport asks.
  if (replies.length === 0) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? replies : replies[0], {
    headers: { 'cache-control': 'no-store' },
  });
}

async function handle(message: IRpcRequest, deps: { today: Date; returns: IReturnStore }) {
  const id = message.id;
  const isNotification = id === undefined;
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string')
    return isNotification ? undefined : failure(id ?? null, -32600, 'Invalid request');
  const params = (message.params ?? {}) as Record<string, unknown>;
  switch (message.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      return success(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return success(id, {});
    case 'tools/list':
      return success(id, {
        tools: CATALOG_TOOLS.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters,
          annotations: { readOnlyHint: true },
        })),
      });
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!CATALOG_TOOLS.some((tool) => tool.name === name))
        return failure(id, -32602, `Unknown tool: ${name}`);
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const outcome = await runTool(name, args, {
        today: deps.today,
        returns: deps.returns,
        newId: () => '',
      });
      return success(
        id,
        outcome.ok
          ? {
              content: [{ type: 'text', text: JSON.stringify(outcome.output) }],
              structuredContent: outcome.output,
              isError: false,
            }
          : { content: [{ type: 'text', text: outcome.error }], isError: true },
      );
    }
    default:
      return isNotification
        ? undefined
        : failure(id, -32601, `Method not found: ${message.method}`);
  }
}

const success = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const failure = (id: unknown, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

function rpcError(id: unknown, code: number, message: string, status: number): Response {
  return Response.json(failure(id, code, message), { status });
}

function bearer(request: Request): string {
  return /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
}

/** Compares two secrets by their digests, so the time taken says nothing about either. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let difference = 0;
  for (let i = 0; i < x.length; i += 1) difference |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return difference === 0;
}
