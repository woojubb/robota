/** Public-client OAuth for MCP servers with a same-origin issuer and client metadata support. */
import { base64Url, randomId } from '@robota-sdk/service-kit';

import { refuse } from '../person/feature';
import { boundedJson } from './discovery';

export const CLIENT_PATH = '/oauth-client.json';
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function clientDocument(publicUrl: string) {
  const base = new URL(publicUrl);
  if (base.protocol !== 'https:') refuse('unavailable');
  return {
    client_id: base.origin + CLIENT_PATH, client_name: 'Robota Desk',
    redirect_uris: [base.origin + '/app/settings'],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

interface IProvider {
  resource: string;
  issuer: string;
  client: string;
  tokenUrl: string;
  revokeUrl?: string;
  scope: string;
}

export interface ILogin extends IProvider {
  name: string;
  verifier: string;
  redirect: string;
}

export interface IGrant extends IProvider {
  expiresAt?: number;
  refresh?: string;
}

export interface ICredential {
  token: string;
  grant: IGrant;
}

/** Do not follow an issuer to another origin or trust a token endpoint from the browser. */
function endpoint(value: unknown, origin: string): string {
  if (typeof value !== 'string' || value.length > 2_048 || !URL.canParse(value)) refuse('unavailable');
  const url = new URL(value);
  if (url.origin !== origin || url.protocol !== 'https:' || url.username || url.password ||
    url.search || url.hash) refuse('unavailable');
  return value;
}

async function metadata(origin: string, paths: string[], signal: AbortSignal) {
  for (const path of new Set(paths)) {
    const response = await fetch(origin + path, { signal, redirect: 'manual', headers: { accept: 'application/json' } });
    if (response.status === 404) {
      await response.body?.cancel();
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      refuse('unavailable');
    }
    const data = await boundedJson(response, signal);
    if (!object(data)) refuse('unavailable');
    return data;
  }
  return refuse('unavailable');
}

function scopes(value: unknown): string {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 1_024 ||
      !value.split(' ').every((scope) => /^[\x21\x23-\x5B\x5D-\x7E]+$/u.test(scope))) refuse('unavailable');
  return value;
}

export async function authorization(name: string, resource: string, publicUrl: string) {
  const document = clientDocument(publicUrl);
  const { origin, pathname } = new URL(resource);
  const signal = AbortSignal.timeout(8_000);
  const root = '/.well-known/oauth-protected-resource';
  const info = await metadata(origin, [root + pathname, root], signal);
  const issuers = info['authorization_servers'];
  if (info['resource'] !== resource || !Array.isArray(issuers)) refuse('unavailable');
  const issuer = endpoint(issuers[0], origin);
  const path = new URL(issuer).pathname.replace(/\/$/u, '');
  const server = await metadata(origin, [
    '/.well-known/oauth-authorization-server' + path,
    '/.well-known/openid-configuration' + path,
    path + '/.well-known/openid-configuration',
  ], signal);
  const supports = (key: string, value: string) => Array.isArray(server[key]) && server[key].includes(value);
  if (server['issuer'] !== issuer || server['client_id_metadata_document_supported'] !== true ||
      server['authorization_response_iss_parameter_supported'] !== true ||
      !supports('code_challenge_methods_supported', 'S256') || !supports('response_types_supported', 'code') ||
      (server['token_endpoint_auth_methods_supported'] !== undefined &&
       !supports('token_endpoint_auth_methods_supported', 'none'))) refuse('unavailable');
  const requested = info['scopes_supported'] === undefined ? [] : info['scopes_supported'];
  if (!Array.isArray(requested) || requested.some((scope) => typeof scope !== 'string' || scope.includes(' ')))
    refuse('unavailable');
  const login: ILogin = {
    name, resource, issuer, client: document.client_id, redirect: document.redirect_uris[0],
    tokenUrl: endpoint(server['token_endpoint'], origin),
    ...(server['revocation_endpoint'] !== undefined
      ? { revokeUrl: endpoint(server['revocation_endpoint'], origin) } : {}),
    scope: scopes(requested.join(' ')),
    verifier: randomId(32),
  };
  const state = randomId(32);
  const proof = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(login.verifier));
  const target = new URL(endpoint(server['authorization_endpoint'], origin));
  target.search = new URLSearchParams({
    response_type: 'code', client_id: login.client, redirect_uri: login.redirect,
    state, resource, ...(login.scope ? { scope: login.scope } : {}),
    code_challenge_method: 'S256', code_challenge: base64Url(new Uint8Array(proof)),
  }).toString();
  return { state, login, redirect: { url: target.href, issuer, scope: login.scope } };
}

async function exchange(provider: IProvider, fields: Record<string, string>, now: number, previous?: string)
  : Promise<ICredential> {
  const { tokenUrl, issuer, client, resource, revokeUrl } = provider;
  const signal = AbortSignal.timeout(6_000);
  const response = await fetch(tokenUrl, {
    method: 'POST', signal, redirect: 'manual', headers: { accept: 'application/json' },
    body: new URLSearchParams({ ...fields, client_id: client, resource }),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    refuse('sign_in_required');
  }
  const data = await boundedJson(response, signal);
  if (!object(data) || typeof data['token_type'] !== 'string' || data['token_type'].toLowerCase() !== 'bearer')
    refuse('unavailable');
  const token = data['access_token'];
  const refresh = data['refresh_token'] === undefined ? previous : data['refresh_token'];
  const lifetime = data['expires_in'];
  if (typeof token !== 'string' || token.length > 4_096 || !/^[A-Za-z0-9._~+/-]{16,}=*$/u.test(token) ||
      (refresh !== undefined && (typeof refresh !== 'string' || !refresh.length || refresh.length > 4_096)) ||
      (lifetime !== undefined && (typeof lifetime !== 'number' || !Number.isSafeInteger(lifetime) ||
        lifetime <= 0 || !Number.isSafeInteger(now + lifetime * 1_000)))) refuse('unavailable');
  const scope = data['scope'] === undefined ? provider.scope : scopes(data['scope']);
  if ((provider.scope && scope.split(' ').some((part) => !provider.scope.split(' ').includes(part))) ||
      scope.includes(token) || (refresh && scope.includes(refresh))) refuse('unavailable');
  return {
    token, grant: { tokenUrl, issuer, client, resource, scope,
      ...(revokeUrl ? { revokeUrl } : {}), ...(refresh ? { refresh } : {}),
      ...(typeof lifetime === 'number' ? { expiresAt: now + lifetime * 1_000 } : {}),
    },
  };
}

export const redeem = (login: ILogin, code: string, now: number) =>
  exchange(login, { grant_type: 'authorization_code', code, redirect_uri: login.redirect, code_verifier: login.verifier }, now);

export const renew = (grant: IGrant, now: number) =>
  exchange(grant, { grant_type: 'refresh_token', refresh_token: grant.refresh ?? refuse('sign_in_required') }, now, grant.refresh);

export async function revoke({ token, grant }: ICredential) {
  if (!grant.revokeUrl) return 'unsupported' as const;
  const signal = AbortSignal.timeout(6_000);
  const tokens = new Map([[token, 'access_token']]);
  if (grant.refresh) tokens.set(grant.refresh, 'refresh_token');
  let confirmed = true;
  for (const [value, type] of tokens) {
    try {
      const response = await fetch(grant.revokeUrl, {
        method: 'POST', redirect: 'manual', signal,
        body: new URLSearchParams({ client_id: grant.client, token: value, token_type_hint: type }),
      });
      if (response.status !== 200) confirmed = false;
      await response.body?.cancel();
    } catch {
      confirmed = false;
    }
  }
  return confirmed ? 'confirmed' as const : 'unconfirmed' as const;
}
