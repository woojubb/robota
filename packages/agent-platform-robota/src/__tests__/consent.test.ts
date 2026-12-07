import { createWebFetchEgress } from '@robota-sdk/agent-mcp';
import type { IConnectionAttention } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { watchConsent } from '../consent.js';
import { mcpSignIn, OAUTH_SECRET } from '../mcp-oauth.js';
import { connectMcpServers } from '../mcp-tools.js';

const RUN = { projectId: 'p_test', runId: 'run-consent' };
const signal = new AbortController().signal;
const CHALLENGE = 'Bearer error="insufficient_scope", scope="catalog:read catalog:stock"';

/** An MCP server whose `stock` tool needs a scope the token lacks; with `refuseAll`, every request does. */
function server(options: { refuseAll?: boolean } = {}): typeof fetch {
  return async (input, init) => {
    const message = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: any };
    const refuse =
      options.refuseAll || (message.method === 'tools/call' && message.params?.name === 'stock');
    if (refuse)
      return new Response('forbidden', { status: 403, headers: { 'www-authenticate': CHALLENGE } });
    if (message.id === undefined) return new Response(null, { status: 202 });
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 's', version: '1' },
          }
        : message.method === 'tools/list'
          ? {
              tools: [
                {
                  name: 'search',
                  inputSchema: { type: 'object' },
                  annotations: { readOnlyHint: true },
                },
                {
                  name: 'stock',
                  inputSchema: { type: 'object' },
                  annotations: { readOnlyHint: true },
                },
              ],
            }
          : { content: [{ type: 'text', text: 'ok' }], isError: false };
    return Response.json({ jsonrpc: '2.0', id: message.id, result });
  };
}

function flags() {
  const left: { name: string; attention: IConnectionAttention | undefined }[] = [];
  return {
    left,
    context: {
      flagConnection: async (name: string, attention: IConnectionAttention | undefined) => {
        left.push({ name, attention });
      },
    },
  };
}

const drive = [{ name: 'drive', url: 'https://mcp.example/mcp' }];

describe('step-up consent', () => {
  it('notes the connection with granted and asked scopes and tells the agent nothing was done', async () => {
    const { left, context } = flags();
    const consent = watchConsent(context, new Map([['drive', 'catalog:read']]));
    const hosted = consent.wrap(
      await connectMcpServers(drive, createWebFetchEgress(server()), signal, RUN, (name, scope) =>
        consent.onScopeChallenge(name, scope),
      ),
    );
    try {
      expect(await hosted.call('drive__search', {}, signal)).toEqual({
        text: 'ok',
        isError: false,
      });
      expect(left).toEqual([]);
      const refused = await hosted.call('drive__stock', {}, signal);
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('asks for more consent');
      expect(left).toEqual([
        { name: 'drive', attention: { reason: 'consent', detail: 'catalog:read catalog:stock' } },
      ]);
    } finally {
      await hosted.close();
    }
  });

  it('names the connection that was refused when two share an address', async () => {
    const { left, context } = flags();
    const consent = watchConsent(
      context,
      new Map([
        ['work', 'catalog:read'],
        ['home', 'catalog:read'],
      ]),
    );
    const hosted = consent.wrap(
      await connectMcpServers(
        [
          { name: 'work', url: 'https://mcp.example/mcp' },
          { name: 'home', url: 'https://mcp.example/mcp' },
        ],
        createWebFetchEgress(server()),
        signal,
        RUN,
        (name, scope) => consent.onScopeChallenge(name, scope),
      ),
    );
    try {
      expect((await hosted.call('home__stock', {}, signal)).isError).toBe(true);
      expect(left.map((entry) => entry.name)).toEqual(['home']);
      expect(await hosted.call('work__search', {}, signal)).toEqual({ text: 'ok', isError: false });
    } finally {
      await hosted.close();
    }
  });

  it('fails a connect that the server refuses for scope by the connection name', async () => {
    const { left, context } = flags();
    const consent = watchConsent(context, new Map([['drive', 'catalog:read']]));
    const error = await connectMcpServers(
      drive,
      createWebFetchEgress(server({ refuseAll: true })),
      signal,
      RUN,
      (name, scope) => consent.onScopeChallenge(name, scope),
    ).catch(async (failure: unknown) => (await consent.failure()) ?? failure);
    expect(error).toMatchObject({ reason: 'agent.run/connection-needs-consent' });
    expect(left[0]?.name).toBe('drive');
  });

  it('leaves connections that did not sign in alone', async () => {
    const { left, context } = flags();
    const consent = watchConsent(context, new Map());
    consent.onScopeChallenge('drive', 'catalog:stock');
    expect(await consent.failure()).toBeUndefined();
    expect(left).toEqual([]);
  });

  it('shows more consent needed, and asks for the noted scopes when signing in again', async () => {
    const send: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return Response.json({
          resource: 'https://mcp.example/mcp',
          authorization_servers: ['https://auth.example'],
          scopes_supported: ['catalog:read'],
        });
      if (url.pathname === '/.well-known/oauth-authorization-server')
        return Response.json({
          issuer: 'https://auth.example',
          authorization_endpoint: 'https://auth.example/authorize',
          token_endpoint: 'https://auth.example/token',
          code_challenge_methods_supported: ['S256'],
          client_id_metadata_document_supported: true,
        });
      return new Response('no', { status: 404 });
    };
    const signIn = mcpSignIn({ fetch: send });
    const config = { url: 'https://mcp.example/mcp', auth: 'oauth' };
    const attention = { reason: 'consent', detail: 'catalog:read catalog:stock' };
    expect(signIn.status(config, [OAUTH_SECRET.accessToken], attention)).toBe('more_consent');
    expect(signIn.status(config, [OAUTH_SECRET.accessToken])).toBe('signed_in');
    const { url, pending } = await signIn.begin({
      config,
      secretNames: [OAUTH_SECRET.accessToken],
      state: 's',
      redirectUri: 'https://console.example/cb',
      clientMetadataUrl: 'https://console.example/client.json',
      attention,
    });
    expect(new URL(url).searchParams.get('scope')).toBe('catalog:read catalog:stock');
    expect(pending.scope).toBe('catalog:read catalog:stock');
  });
});
