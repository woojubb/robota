/** A bounded Streamable HTTP MCP session to a public HTTPS destination. */
const MAX_URL_CHARS = 2_048;
const MAX_RESPONSE_BYTES = 512 * 1_024;
const MAX_TOOLS = 64;
const MAX_DESCRIPTION_CHARS = 500;
const PROBE_MS = 10_000;
const REQUEST_MS = 4_000;
const MAX_PAGES = 4;
const SUPPORTED = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);

/** Worker fetch needs its global receiver, even when the transport keeps it as a method. */
const outboundFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);

export type TMcpDiscoveryFailure = 'invalid_url' | 'sign_in' | 'unavailable';

/** Fixed error words: a remote response or a URL path may contain somebody's credential. */
export class McpDiscoveryFailure extends Error {
  constructor(readonly reason: TMcpDiscoveryFailure, readonly status?: 401 | 403) {
    super(reason);
    this.name = 'McpDiscoveryFailure';
  }
}

const unavailable = (): never => {
  throw new McpDiscoveryFailure('unavailable');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A public HTTPS URL with no embedded bearer material. Its normalized form is what is stored. */
export function validateMcpUrl(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_CHARS)
    throw new McpDiscoveryFailure('invalid_url');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new McpDiscoveryFailure('invalid_url');
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/u, '').replace(/^\[|\]$/gu, '');
  // A Worker cannot pin DNS itself. Deployed Worker fetch also refuses private and reserved
  // resolved addresses; this admission refuses IP literals and non-public names before fetch.
  const isIpLiteral = /^\d+\.\d+\.\d+\.\d+$/u.test(hostname) || hostname.includes(':');
  const nonPublicName =
    !hostname.includes('.') ||
    ['localhost', 'local', 'internal', 'home.arpa', 'test'].some(
      (suffix) => hostname === suffix || hostname.endsWith('.' + suffix),
    );
  // A credential-bearing URL must never enter the Platform run ledger. Only plain endpoint paths
  // are accepted; opaque path components and credential labels may be signed URLs in disguise.
  const components = url.pathname.split('/').filter(Boolean);
  const credentialPath = components.some(
    (part) =>
      part.includes('%') ||
      /(token|secret|password|api[-_]?key|bearer|credential)/iu.test(part) ||
      part.length > 64 ||
      /^[a-f0-9]{24,}$/iu.test(part) ||
      (part.length >= 32 && /^[a-z0-9_-]+$/iu.test(part) && /[a-z]/iu.test(part) && /\d/u.test(part)),
  );
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    isIpLiteral ||
    nonPublicName ||
    credentialPath
  )
    throw new McpDiscoveryFailure('invalid_url');
  return url.toString();
}

interface IWire {
  url: string;
  fetchImpl: typeof globalThis.fetch;
  signal: AbortSignal;
  bearer?: string;
  current?: () => boolean;
  session?: string;
  version?: string;
}

/** Read one JSON document or the matching JSON-RPC event from SSE without waiting for an open stream to end. */
export async function boundedJson(response: Response, signal: AbortSignal, rpcId?: number): Promise<unknown> {
  if (signal.aborted) unavailable();
  const kind = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const json = kind === 'application/json' ||
    (rpcId === undefined && kind?.startsWith('application/') && kind.endsWith('+json'));
  if (!json && (rpcId === undefined || kind !== 'text/event-stream')) {
    await response.body?.cancel().catch(() => undefined);
    unavailable();
  }
  const length = Number(response.headers.get('content-length'));
  if (length > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    unavailable();
  }
  const reader = response.body?.getReader() ?? unavailable();
  const abort = () => { void reader.cancel(); };
  signal.addEventListener('abort', abort, { once: true });
  const decoder = new TextDecoder();
  let body = '';
  let bytes = 0;
  try {
    for (;;) {
      const read = await reader.read();
      if (read.done) break;
      bytes += read.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) unavailable();
      body += decoder.decode(read.value, { stream: true });
      if (kind !== 'text/event-stream') continue;
      // A CR at the end of a chunk may be the first half of CRLF. Keep it until
      // the next chunk so one line ending cannot become an empty SSE event.
      const trailingCr = body.endsWith('\r');
      const stable = trailingCr ? body.slice(0, -1) : body;
      body = stable.replace(/\r\n?/gu, '\n') + (trailingCr ? '\r' : '');
      let boundary = body.indexOf('\n\n');
      while (boundary >= 0) {
        const event = body.slice(0, boundary);
        body = body.slice(boundary + 2);
        const data = event
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data !== '') {
          let parsed: unknown;
          try { parsed = JSON.parse(data); } catch { unavailable(); }
          if (object(parsed) && parsed['id'] === rpcId) return parsed;
        }
        boundary = body.indexOf('\n\n');
      }
    }
    if (!json) unavailable();
    try { return JSON.parse(body + decoder.decode()); } catch { return unavailable(); }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => undefined);
  }
}

async function post(wire: IWire, message: Record<string, unknown>): Promise<Response> {
  const headers = new Headers({
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  });
  if (wire.current && !wire.current()) unavailable();
  if (wire.bearer) headers.set('authorization', 'Bearer ' + wire.bearer);
  if (wire.version) headers.set('mcp-protocol-version', wire.version);
  if (wire.session) headers.set('mcp-session-id', wire.session);
  const signal = AbortSignal.any([wire.signal, AbortSignal.timeout(REQUEST_MS)]);
  let response: Response;
  try {
    response = await wire.fetchImpl(wire.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      redirect: 'manual',
      signal,
    });
  } catch {
    return unavailable();
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    throw new McpDiscoveryFailure('sign_in', response.status);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    unavailable();
  }
  return response;
}

async function rpc(wire: IWire, id: number, method: string, params: Record<string, unknown>) {
  const response = await post(wire, { id, method, params });
  const signal = AbortSignal.any([wire.signal, AbortSignal.timeout(REQUEST_MS)]);
  const message = await boundedJson(response, signal, id);
  if (!object(message)) throw new McpDiscoveryFailure('unavailable');
  const result = message['result'];
  if (message['jsonrpc'] !== '2.0' || message['id'] !== id || !object(result))
    throw new McpDiscoveryFailure('unavailable');
  if (message['error'] !== undefined || (wire.bearer && JSON.stringify(result).includes(wire.bearer)))
    return unavailable();
  return { result, response };
}

export interface IMcpDiscovery {
  server: string;
  tools: {
    name: string; description: string; inputSchema?: Record<string, unknown>; readOnly?: boolean;
  }[];
}

async function session<T>(
  raw: string,
  fetchImpl: typeof globalThis.fetch,
  bearer: string | undefined,
  use: (wire: IWire, server: string, tools: boolean) => Promise<T>,
  current?: () => boolean,
): Promise<T> {
  const url = validateMcpUrl(raw);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_MS);
  const wire: IWire = {
    url, fetchImpl, signal: controller.signal, ...(bearer ? { bearer } : {}), ...(current ? { current } : {}),
  };
  try {
    const opened = await rpc(wire, 1, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'robota-desk', version: '0.1.1' },
    });
    const version = opened.result['protocolVersion'];
    const info = opened.result['serverInfo'];
    const capabilities = opened.result['capabilities'];
    if (typeof version !== 'string' || !SUPPORTED.has(version))
      throw new McpDiscoveryFailure('unavailable');
    if (!object(info)) throw new McpDiscoveryFailure('unavailable');
    const server = info['name'];
    if (
      typeof server !== 'string' ||
      typeof info['version'] !== 'string' ||
      info['version'].length === 0
    ) throw new McpDiscoveryFailure('unavailable');
    const shownServer = server.replace(/\s+/gu, ' ').trim().slice(0, 100);
    if (shownServer === '') throw new McpDiscoveryFailure('unavailable');
    if (!object(capabilities)) throw new McpDiscoveryFailure('unavailable');
    wire.version = version;
    const session = opened.response.headers.get('mcp-session-id');
    if (session) {
      if (
        session.length > 256 ||
        [...session].some((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code < 32 || code === 127;
        })
      ) unavailable();
      wire.session = session;
    }
    const ready = await post(wire, { method: 'notifications/initialized' });
    await ready.body?.cancel().catch(() => undefined);
    return await use(wire, shownServer, object(capabilities['tools']));
  } catch (error) {
    if (error instanceof McpDiscoveryFailure) throw error;
    throw new McpDiscoveryFailure('unavailable');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Discovery alone never calls a tool or proves a service can read data. */
export function discoverMcp(
  raw: string,
  fetchImpl: typeof globalThis.fetch = outboundFetch,
  bearer?: string,
  current?: () => boolean,
): Promise<IMcpDiscovery> {
  return session<IMcpDiscovery>(raw, fetchImpl, bearer, async (wire, shownServer, available) => {
    if (!available) return { server: shownServer, tools: [] };
    const tools: IMcpDiscovery['tools'] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = await rpc(wire, page + 2, 'tools/list', cursor ? { cursor } : {});
      const entries = listed.result['tools'];
      if (!Array.isArray(entries)) throw new McpDiscoveryFailure('unavailable');
      for (const item of entries) {
        if (!object(item) || typeof item['name'] !== 'string' ||
          item['name'].length === 0 || item['name'].length > 128 ||
          !object(item['inputSchema']) || item['inputSchema']['type'] !== 'object' ||
          tools.some((tool) => tool.name === item['name'])) unavailable();
        tools.push({
          name: item['name'],
          ...(bearer ? { inputSchema: item['inputSchema'] as Record<string, unknown> } : {}),
          ...(object(item['annotations']) && item['annotations']['readOnlyHint'] === true
            ? { readOnly: true } : {}),
          description: typeof item['description'] === 'string'
            ? item['description'].slice(0, MAX_DESCRIPTION_CHARS) : '',
        });
        if (tools.length > MAX_TOOLS) unavailable();
      }
      const next = listed.result['nextCursor'];
      if (next === undefined) return { server: shownServer, tools };
      if (typeof next !== 'string' || next.length === 0 || next.length > 256 || cursors.has(next))
        throw new McpDiscoveryFailure('unavailable');
      cursors.add(next);
      cursor = next;
    }
    return unavailable();
  }, current);
}

/** Send only the approved tool and arguments. The caller has already durably claimed this attempt. */
export function callPersonalTool(
  url: string,
  token: string,
  tool: string,
  args: Record<string, unknown>,
  current: () => boolean,
  fetchImpl: typeof globalThis.fetch = outboundFetch,
): Promise<string> {
  return session(url, fetchImpl, token, async (wire, _server, available) => {
    if (!available) return unavailable();
    const { result } = await rpc(wire, 2, 'tools/call', { name: tool, arguments: args });
    if (result['isError'] !== undefined && result['isError'] !== false) return unavailable();
    const content = result['content'];
    if (!Array.isArray(content)) return unavailable();
    const output = content.flatMap((item: unknown) =>
      object(item) && item['type'] === 'text' && typeof item['text'] === 'string' ? [item['text']] : [],
    ).join('\n');
    if (!output.trim() || output.includes(token) || new TextEncoder().encode(output).length > 16_384)
      return unavailable();
    return output;
  }, current);
}
