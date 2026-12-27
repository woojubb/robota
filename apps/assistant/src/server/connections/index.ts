/** Person-owned remote MCP services. Protocol discovery happens before a record can be saved. */
import {
  MAX_MCP_SERVERS,
  mcpToolIndex,
  stepsOf,
  type IAgentMcpServer,
} from '@robota-sdk/agent-platform-robota/contract';
import { cut, numberOf, oneLine, textOf, visible, type TRow } from '@robota-sdk/service-kit';

import type { IConnectionView } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IConnections, IPorts } from '../person/ports';
import { ASSIGNED_ISSUES, checkAccount } from './assigned-issues';
import type { IGrant } from './oauth-client';
import { createOAuth, OAUTH_TABLES } from './oauth-store';
import { checkedSchema } from './tool-schema';
import { discoverMcp, McpDiscoveryFailure, validateMcpUrl } from './discovery';

const NAME = /^[a-z][a-z0-9-]{0,31}$/u;
const MAX_TOOL_NAMES = 64;
const MAX_DESCRIPTION = 500;
const MAX_SERVER = 200;
const MIN_TOKEN = 16;
const MAX_TOKEN = 4_096;

export const CONNECTION_TABLES = [
  [
    `CREATE TABLE connections (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL UNIQUE, server TEXT NOT NULL, tools TEXT NOT NULL,
      enabled_tools TEXT NOT NULL, checked_at INTEGER NOT NULL, used_at INTEGER)`,
  ],
  [
    "ALTER TABLE connections ADD COLUMN authentication TEXT NOT NULL DEFAULT 'none'",
    `CREATE TABLE connection_credentials (
      connection_id TEXT PRIMARY KEY, token TEXT NOT NULL) WITHOUT ROWID`,
    `CREATE TABLE connection_attempts (
      approval TEXT PRIMARY KEY, run TEXT NOT NULL, server TEXT NOT NULL, url TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('sending','done','unknown')), output TEXT) WITHOUT ROWID`,
  ],
  ["ALTER TABLE connections ADD COLUMN method TEXT NOT NULL DEFAULT 'mcp'"],
  OAUTH_TABLES,
] as const;

type TDiscover = typeof discoverMcp;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function submittedServers(submitted: string): IAgentMcpServer[] {
  try {
    const body: unknown = JSON.parse(submitted);
    const request = object(body) ? body['request'] : undefined;
    const servers = object(request) ? request['mcpServers'] : undefined;
    if (!Array.isArray(servers)) return [];
    return servers.filter((server): server is IAgentMcpServer =>
      object(server) && typeof server['name'] === 'string' &&
      typeof server['url'] === 'string' && server['requireApproval'] === 'always' &&
      Array.isArray(server['allowedTools']) &&
      server['allowedTools'].every((tool: unknown) => typeof tool === 'string') &&
      server['headers'] === undefined,
    );
  } catch {
    return [];
  }
}

function publicRecord(row: TRow): IConnectionView {
  const used = row['used_at'];
  return {
    id: textOf(row, 'id'),
    name: textOf(row, 'name'),
    url: textOf(row, 'url'),
    server: textOf(row, 'server'),
    method: textOf(row, 'method') as IConnectionView['method'],
    authentication: textOf(row, 'authentication') as IConnectionView['authentication'],
    state: used === null ? 'discovered' : 'responded',
    tools: JSON.parse(textOf(row, 'tools')) as IConnectionView['tools'],
    enabledTools: JSON.parse(textOf(row, 'enabled_tools')) as string[],
    checkedAt: new Date(numberOf(row, 'checked_at')).toISOString(),
    ...(used === null ? {} : { lastUsedAt: new Date(numberOf(row, 'used_at')).toISOString() }),
  };
}

function checkedToken(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length < MIN_TOKEN || value.length > MAX_TOKEN ||
      !/^[A-Za-z0-9._~+/-]+=*$/u.test(value)) refuse('invalid');
  return value;
}

function checkedName(value: unknown): string {
  if (typeof value !== 'string' || !NAME.test(value)) refuse('invalid');
  return value;
}

function checkedUrl(value: unknown): string {
  if (typeof value !== 'string') refuse('invalid');
  try {
    return validateMcpUrl(value);
  } catch {
    return refuse('invalid');
  }
}

function checkedTools(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_TOOL_NAMES ||
      value.some((name) => typeof name !== 'string' || name.length === 0 || name.length > 128) ||
      new Set(value).size !== value.length) refuse('invalid');
  return value as string[];
}

function catalogOf(found: Awaited<ReturnType<TDiscover>>): IConnectionView['tools'] {
  if (!Array.isArray(found.tools) || found.tools.length === 0 || found.tools.length > MAX_TOOL_NAMES)
    refuse('unavailable');
  const names = new Set<string>();
  return found.tools.map((tool) => {
    if (typeof tool.name !== 'string' || tool.name.length === 0 || tool.name.length > 128 ||
        oneLine(visible(tool.name)) !== tool.name || names.has(tool.name)) refuse('unavailable');
    names.add(tool.name);
    return {
      name: tool.name,
      ...(tool.readOnly === true ? { readOnly: true } : {}),
      ...(tool.inputSchema ? { inputSchema: checkedSchema(tool.inputSchema) } : {}),
      description: typeof tool.description === 'string'
        ? cut(oneLine(visible(tool.description)), MAX_DESCRIPTION)
        : '',
    };
  });
}

export function createConnections(core: ICore, ports: IPorts, discover: TDiscover = discoverMcp, publicUrl = '') {
  const oauth = createOAuth(core, publicUrl);
  const viewOf = (row: TRow): IConnectionView => {
    const record = publicRecord(row);
    return record.authentication === 'none' ? record : { ...record, ...oauth.view(record.id) };
  };
  let leaving = false;
  const one = (where: string, value: string): IConnectionView | undefined =>
    core.sql.all(`SELECT * FROM connections WHERE ${where}`, value).map(viewOf)[0];
  const byId = (id: string) => one('id = ?', id);
  const byName = (name: string) => one('name = ?', name);
  const byUrl = (url: string) => one('url = ?', url);
  const views = (): IConnectionView[] =>
    core.sql.all('SELECT * FROM connections ORDER BY name').map(viewOf);

  const probe = async (name: string, url: string, method: IConnectionView['method'], token?: string) => {
    if (token && (name.includes(token) || url.includes(token))) refuse('invalid');
    if (method === 'github-issues') return checkAccount(token ?? refuse('invalid'));
    let found: Awaited<ReturnType<TDiscover>>;
    try {
      found = await discover(url, undefined, token, () => !leaving);
    } catch (error) {
      if (error instanceof McpDiscoveryFailure && error.reason === 'sign_in')
        return refuse('sign_in_required');
      return refuse('unavailable');
    }
    const tools = catalogOf(found);
    // Signed-in tools use an index in the personal service and are called by raw name.
    if (token === undefined && !mcpToolIndex(name, tools)) refuse('unavailable');
    const server = typeof found.server === 'string'
      ? cut(oneLine(visible(found.server)), MAX_SERVER) || name : name;
    if (token && (JSON.stringify({ server, tools }).includes(token) ||
        tools.some((tool) => !tool.inputSchema))) refuse('unavailable');
    return { server, tools };
  };

  async function add(
    name: string, url: string, method: IConnectionView['method'], token?: string, grant?: IGrant,
    current: () => boolean = () => true,
  ) {
    if (ports.companions.byAlias(name)) refuse('conflict');
    const known = byName(name);
    if (known) {
      if (known.url !== url || token !== undefined || known.authentication !== 'none') refuse('conflict');
      return { connection: known };
    }
    if (byUrl(url)) refuse('conflict');
    if (views().length >= MAX_MCP_SERVERS) refuse('full');
    const { server, tools } = await probe(name, url, method, token);
    if (grant?.refresh && JSON.stringify({ server, tools }).includes(grant.refresh)) refuse('unavailable');
    return core.change(() => {
      if (leaving || !current()) refuse('signed_out');
      if (ports.companions.byAlias(name)) refuse('conflict');
      const repeated = byName(name);
      if (repeated) {
        if (repeated.url !== url || token !== undefined || repeated.authentication !== 'none') refuse('conflict');
        return { connection: repeated };
      }
      if (byUrl(url)) refuse('conflict');
      if (views().length >= MAX_MCP_SERVERS) refuse('full');
      const id = core.newId();
      core.sql.run(
        `INSERT INTO connections (id, name, url, server, tools, enabled_tools, checked_at, authentication, method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, name, url, server, JSON.stringify(tools), '[]', core.now(), grant ? 'oauth' : token ? 'token' : 'none', method,
      );
      if (token) core.sql.run(
        'INSERT INTO connection_credentials (connection_id, token, grant_json) VALUES (?, ?, ?)',
        id, token, grant ? JSON.stringify(grant) : null,
      );
      return { connection: byId(id) ?? refuse('unavailable') };
    });
  }

  const port: IConnections = {
    async access(id) {
      const token = await oauth.access(id);
      if (!token) return undefined;
      // Keep the refresh credential inside the store even while checking an untrusted result.
      return { token, safeResult: oauth.resultFilter(id) };
    },
    rejected: oauth.rejected,
    personal: () => views().filter((service) =>
      service.authentication !== 'none' && !service.needsSignIn && service.enabledTools.length > 0),
    forRun: () => views().flatMap(({ name, url, enabledTools, authentication, tools }) =>
      authentication === 'none' && enabledTools.length > 0 && mcpToolIndex(name, tools)
        ? [{ name, url, allowedTools: enabledTools, requireApproval: 'always' as const }]
        : [],
    ),
    byName,
    recordResults(run, submitted) {
      const selected = submittedServers(submitted);
      if (selected.length === 0) return;
      const steps = stepsOf(run);
      const confirmed = new Set<string>();
      for (const result of steps) {
        if (result.type !== 'tool_result' || typeof result.server !== 'string' ||
            (result.isError !== undefined && result.isError !== false)) continue;
        const calls = steps.filter((step) => step.type === 'tool_call' &&
          step.id === result.id && step.name === result.name && step.server === result.server);
        if (calls.length !== 1) continue;
        const descriptor = selected.find((server) => server.name === result.server);
        const current = byName(result.server);
        if (!descriptor || !current || descriptor.url !== current.url) continue;
        const pinned = core.sql.all(
          'SELECT connection_id, url FROM mcp_run_connections WHERE run = ? AND server = ?',
          run.id, result.server,
        )[0];
        if (pinned?.['connection_id'] !== current.id || pinned['url'] !== current.url) continue;
        const tool = mcpToolIndex(result.server, current.tools)?.get(result.name)?.name;
        if (!tool || !descriptor.allowedTools?.includes(tool) ||
            !current.enabledTools.includes(tool)) continue;
        const approvals = core.sql.all(
          'SELECT state, server, connection_id, url, tool FROM mcp_approvals WHERE run = ? AND call = ?',
          run.id, result.id,
        );
        const approved = approvals.length === 1 ? approvals[0] : undefined;
        if (approved?.['state'] !== 'approved' || approved['server'] !== result.server ||
            approved['connection_id'] !== current.id || approved['url'] !== current.url ||
            approved['tool'] !== tool) continue;
        confirmed.add(current.name);
      }
      for (const name of confirmed)
        core.sql.run('UPDATE connections SET used_at = ? WHERE name = ?', core.now(), name);
    },
  };

  const feature = {
    name: 'connections',
    tables: CONNECTION_TABLES,
    routes: {
      'GET /connections': () => ({ connections: views() }),
      'POST /connections': async ({ body }) => {
        const name = checkedName(body['name']);
        const method = body['method'] === undefined ? 'mcp' : body['method'];
        if (method !== 'mcp' && method !== 'github-issues') refuse('invalid');
        const token = checkedToken(body['token']);
        if (method === 'github-issues' && (!token || body['url'] !== undefined)) refuse('invalid');
        const url = method === 'github-issues' ? ASSIGNED_ISSUES : checkedUrl(body['url']);
        return add(name, url, method, token);
      },
      'POST /connections/oauth/start': ({ body, session }) => {
        const name = checkedName(body['name']);
        const url = checkedUrl(body['url']);
        if (byName(name) || byUrl(url) || ports.companions.byAlias(name)) refuse('conflict');
        if (views().length >= MAX_MCP_SERVERS) refuse('full');
        return oauth.start(name, url, session);
      },
      'POST /connections/oauth/finish': ({ body, session }) =>
        oauth.complete(session, body, (login, { token, grant }, current) =>
          add(login.name, login.resource, 'mcp', token, grant, current)),
      'PUT /connections/:id/token': async ({ params: [id = ''], body }) => {
        const token = checkedToken(body['token']) ?? refuse('invalid');
        const before = byId(id) ?? refuse('not_found');
        if (before.authentication !== 'token') refuse('invalid');
        const { server, tools } = await probe(before.name, before.url, before.method, token);
        const next = core.change(() => {
          if (leaving) refuse('signed_out');
          const current = byId(id);
          if (!current || current.url !== before.url) refuse('conflict');
          const replacement = core.newId();
          core.sql.run('DELETE FROM connection_credentials WHERE connection_id = ?', id);
          core.sql.run(
            `UPDATE connections SET id = ?, server = ?, tools = ?, enabled_tools = '[]',
             checked_at = ?, used_at = NULL WHERE id = ?`,
            replacement, server, JSON.stringify(tools), core.now(), id,
          );
          core.sql.run('INSERT INTO connection_credentials (connection_id, token) VALUES (?, ?)', replacement, token);
          ports.mcpApprovals.revoke(before.name);
          return byId(replacement) ?? refuse('unavailable');
        });
        ports.turns.connectionChanged(before.name);
        ports.turns.kick();
        return { connection: next };
      },
      'PATCH /connections/:id': ({ params: [id = ''], body }) => {
        const selected = checkedTools(body['enabledTools']);
        let changedName: string | undefined;
        const result = core.change(() => {
          const current = byId(id) ?? refuse('not_found');
          // Keep older records readable and revocable even when the platform sees a collision.
          if (selected.length && current.authentication === 'none' &&
              !mcpToolIndex(current.name, current.tools)) refuse('unavailable');
          const allowed = new Set(current.tools.map(({ name }) => name));
          if (selected.some((name) => !allowed.has(name))) refuse('invalid');
          const enabled = current.tools.map(({ name }) => name).filter((name) => selected.includes(name));
          if (JSON.stringify(enabled) !== JSON.stringify(current.enabledTools)) {
            core.sql.run('UPDATE connections SET enabled_tools = ? WHERE id = ?', JSON.stringify(enabled), id);
            ports.mcpApprovals.revoke(current.name);
            changedName = current.name;
          }
          return { connection: byId(id) ?? refuse('unavailable') };
        });
        if (changedName) {
          ports.turns.connectionChanged(changedName);
          ports.turns.kick();
        }
        return result;
      },
      'DELETE /connections/:id': ({ params: [id = ''] }) => {
        const revokeGrant = oauth.prepareRevocation(id);
        let changedName: string | undefined;
        const result = core.change(() => {
          const current = byId(id);
          core.sql.run('DELETE FROM connections WHERE id = ?', id);
          if (current) {
            core.sql.run('DELETE FROM connection_credentials WHERE connection_id = ?', id);
            ports.mcpApprovals.revoke(current.name);
            changedName = current.name;
          }
          return {
            removed: true as const,
            ...(current?.authentication === 'token' ? { remoteRevocation: 'unsupported' as const } : {}),
          };
        });
        if (changedName) {
          ports.turns.connectionChanged(changedName);
          ports.turns.kick();
        }
        return revokeGrant
          ? revokeGrant().then((remoteRevocation) => ({ ...result, remoteRevocation }))
          : result;
      },
    },
    wakeAt() {
      const at = core.sql.all('SELECT MIN(expires_at) AS at FROM connection_logins')[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    onWake(now: number) {
      core.sql.run('DELETE FROM connection_logins WHERE expires_at <= ?', now);
    },
    export: () => ({ connections: views() }),
  } satisfies IFeature;

  return {
    port, feature, sessionEnded: oauth.forget,
    /** Do not wait on Platform cleanup to stop outbound calls or discard a credential. */
    leave() {
      leaving = true;
      core.change(() => {
        oauth.leave();
        core.sql.run('DELETE FROM connection_credentials');
        core.sql.run('DELETE FROM connections');
      });
    },
  };
}
