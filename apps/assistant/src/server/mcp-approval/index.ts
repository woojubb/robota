/** A person's decision on an exact MCP call, kept before the platform may execute it. */
import {
  mcpToolIndex,
  type IAgentMcpServer,
  type IAgentToolCall,
  type IAgentToolDecision,
} from '@robota-sdk/agent-platform-robota/contract';
import { numberOf, textOf, type TRow } from '@robota-sdk/service-kit';

import type { IMcpApprovalView } from '../../shared/contract/mcp-approval';
import { canListIssues } from '../connections/assigned-issues';
import { personalCalls, personalName } from '../connections/personal';
import { words } from '../messages/thread';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IMcpApprovals, IPorts } from '../person/ports';

const DECISION_MS = 60 * 60_000;
const WAITING_LIMIT = 8;

type TState = IMcpApprovalView['state'];

interface IApproval {
  id: string;
  run: string;
  action: string;
  call: string;
  service: string;
  server: string;
  connectionId: string;
  url: string;
  tool: string;
  arguments: Record<string, unknown>;
  state: TState;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
}

const rowOf = (row: TRow): IApproval => ({
  id: textOf(row, 'id'),
  run: textOf(row, 'run'),
  action: textOf(row, 'action'),
  call: textOf(row, 'call'),
  service: textOf(row, 'service'),
  server: textOf(row, 'server'),
  connectionId: textOf(row, 'connection_id'),
  url: textOf(row, 'url'),
  tool: textOf(row, 'tool'),
  arguments: JSON.parse(textOf(row, 'arguments')) as Record<string, unknown>,
  state: textOf(row, 'state') as TState,
  createdAt: numberOf(row, 'created_at'),
  expiresAt: numberOf(row, 'expires_at'),
  ...(row['decided_at'] === null ? {} : { decidedAt: numberOf(row, 'decided_at') }),
});

const viewOf = (row: IApproval): IMcpApprovalView => ({
  id: row.id,
  service: row.service,
  server: row.server,
  url: row.url,
  tool: row.tool,
  arguments: row.arguments,
  state: row.state,
  createdAt: new Date(row.createdAt).toISOString(),
  expiresAt: new Date(row.expiresAt).toISOString(),
  ...(row.decidedAt === undefined ? {} : { decidedAt: new Date(row.decidedAt).toISOString() }),
});

export function createMcpApprovals(core: ICore, ports: IPorts) {
  const { sql } = core;
  const personal = personalCalls(core, ports);
  const one = (where: string, ...values: string[]): IApproval | undefined =>
    sql.all(`SELECT * FROM mcp_approvals WHERE ${where}`, ...values).map(rowOf)[0];
  const get = (id: string) => one('id = ?', id);
  const ofCall = (run: string, action: string, call: string) =>
    one('run = ? AND action = ? AND call = ?', run, action, call);
  const stillEnabled = (row: IApproval, call?: IAgentToolCall): boolean => {
    const current = ports.connections.byName(row.server);
    if (current?.id !== row.connectionId || current.url !== row.url ||
        !current.enabledTools.includes(row.tool)) return false;
    if (current.authentication !== 'none') return call?.server === undefined;
    const offered = mcpToolIndex(row.server, current.tools);
    if (!offered) return false;
    if (!call) return current.tools.some(({ name }) => name === row.tool);
    return call.server === row.server && offered.get(call.name)?.name === row.tool &&
      JSON.stringify(call.arguments) === JSON.stringify(row.arguments);
  };

  function set(row: IApproval, state: Exclude<TState, 'waiting'>): void {
    sql.run(
      'UPDATE mcp_approvals SET state = ?, decided_at = ? WHERE id = ? AND state = ?',
      state,
      core.now(),
      row.id,
      'waiting',
    );
    ports.thread.refresh('mcp', row.id);
  }

  const approvedPersonal = (row: IApproval | undefined, call: IAgentToolCall) => {
    if (!row || row.state !== 'approved' || !stillEnabled(row) || call.server !== undefined)
      return undefined;
    const service = ports.connections.byName(row.server);
    if (!service || service.authentication === 'none') return undefined;
    const index = service.tools.findIndex(({ name }) => name === row.tool);
    return call.name === personalName(row.server, index) &&
      JSON.stringify(call.arguments) === JSON.stringify(row.arguments) ? row : undefined;
  };

  const port: IMcpApprovals = {
    /** Pins the exact saved record to the immutable Platform request before it is submitted. */
    snapshot(run, servers) {
      for (const server of servers) {
        const current = ports.connections.byName(server.name);
        if (!current || current.url !== server.url) throw new Error('A connection changed while composing');
        const known = sql.all(
          'SELECT connection_id, url FROM mcp_run_connections WHERE run = ? AND server = ?',
          run,
          server.name,
        )[0];
        if (known) {
          if (known['connection_id'] !== current.id || known['url'] !== server.url)
            throw new Error('A run changed its connection');
          continue;
        }
        sql.run(
          'INSERT INTO mcp_run_connections (run, server, connection_id, service, url) VALUES (?, ?, ?, ?, ?)',
          run,
          server.name,
          current.id,
          current.name,
          server.url,
        );
      }
    },
    current(run: string, servers: readonly IAgentMcpServer[]): boolean {
      return servers.every((server) => {
        const pinned = sql.all(
          'SELECT connection_id, url FROM mcp_run_connections WHERE run = ? AND server = ?',
          run,
          server.name,
        )[0];
        const current = ports.connections.byName(server.name);
        return current !== undefined && mcpToolIndex(server.name, current.tools) !== undefined &&
          pinned?.['connection_id'] === current.id && pinned?.['url'] === current.url &&
          server.url === current.url && server.requireApproval === 'always' &&
          JSON.stringify(server.allowedTools) === JSON.stringify(current.enabledTools);
      });
    },
    view: (id: string): IMcpApprovalView | undefined => {
      const row = get(id);
      return row ? viewOf(row) : ports.companions.approvalView(id);
    },
    /** An action's calls are checked in one database change before any local effect is performed. */
    ensure(run: string, action: string, expiresAt: string, call: IAgentToolCall): boolean {
      const local = call.server === undefined;
      const server = call.server ?? /^personal_([a-z][a-z0-9-]{0,31})_[0-9]+$/u.exec(call.name)?.[1] ?? '';
      const known = ofCall(run, action, call.id);
      if (known) {
        if (known.state === 'waiting') {
          if (!stillEnabled(known, call)) set(known, 'declined');
          else if (known.expiresAt <= core.now()) set(known, 'expired');
        }
        const approved = approvedPersonal(known, call);
        if (approved) return personal.ready(approved);
        return get(known.id)?.state !== 'waiting';
      }
      const pinned = sql.all(
        'SELECT connection_id, service, url FROM mcp_run_connections WHERE run = ? AND server = ?',
        run,
        server,
      )[0];
      const current = ports.connections.byName(server);
      const connection = pinned && current?.id === pinned['connection_id'] &&
        current.url === pinned['url'] ? current : undefined;
      const tools = connection?.tools ?? [];
      const tool = (local
        ? tools.find((_, index) => personalName(server, index) === call.name)
        : mcpToolIndex(server, tools)?.get(call.name))?.name ?? '';
      const permitted = connection && (connection.authentication !== 'none') === local &&
        !connection.needsSignIn &&
        connection.enabledTools.includes(tool) &&
        (connection.method !== 'github-issues' || canListIssues(tool, call.arguments));
      const waiting = numberOf(
        sql.all("SELECT COUNT(*) AS n FROM mcp_approvals WHERE state = 'waiting'")[0] ?? {},
        'n',
      );
      const now = core.now();
      const platformExpiry = Date.parse(expiresAt);
      const deadline = Number.isFinite(platformExpiry)
        ? Math.min(now + DECISION_MS, platformExpiry)
        : now;
      const row: IApproval = {
        id: core.newId(),
        run,
        action,
        call: call.id,
        service: typeof pinned?.['service'] === 'string' ? pinned['service'] : server,
        server,
        connectionId: typeof pinned?.['connection_id'] === 'string' ? pinned['connection_id'] : '',
        url: typeof pinned?.['url'] === 'string' ? pinned['url'] : '',
        tool: tool || call.name,
        arguments: call.arguments,
        state: permitted && waiting < WAITING_LIMIT && deadline > now ? 'waiting' : 'declined',
        createdAt: now,
        expiresAt: deadline,
        ...(permitted && waiting < WAITING_LIMIT && deadline > now ? {} : { decidedAt: now }),
      };
      sql.run(
        `INSERT INTO mcp_approvals
          (id, run, action, call, service, server, connection_id, url, tool, arguments, state, created_at, expires_at, decided_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id,
        row.run,
        row.action,
        row.call,
        row.service,
        row.server,
        row.connectionId,
        row.url,
        row.tool,
        JSON.stringify(row.arguments),
        row.state,
        row.createdAt,
        row.expiresAt,
        row.decidedAt ?? null,
      );
      if (row.state === 'waiting')
        ports.thread.add({
          who: 'assistant',
          cause: 'notice',
          text: words[ports.profile.locale()].mcpApproval,
          turn: ports.turns.view()?.id,
          cards: [{ kind: 'mcp', id: row.id }],
          deliver: { urgency: 'own' },
        });
      return row.state !== 'waiting';
    },
    personalResult(run, action, call) {
      const row = ofCall(run, action, call.id);
      return personal.result(approvedPersonal(row, call), call);
    },
    decision(run: string, action: string, call: IAgentToolCall): IAgentToolDecision {
      const row = ofCall(run, action, call.id);
      const approve = call.server !== undefined && row?.state === 'approved' && stillEnabled(row, call);
      return { toolCallId: call.id, approve };
    },
    cancelRun(run: string): void {
      ports.companions.cancelRun(run);
      const pending = sql
        .all("SELECT * FROM mcp_approvals WHERE run = ? AND state = 'waiting'", run)
        .map(rowOf);
      pending.forEach((row) => set(row, 'expired'));
    },
    /** The run no longer needs its connection identity; visible cards keep their decisions. */
    finishRun(run: string): void {
      ports.companions.finishRun(run);
      sql.run('DELETE FROM mcp_run_connections WHERE run = ?', run);
      sql.run(
        "DELETE FROM mcp_approvals WHERE run = ? AND id NOT IN (SELECT ref FROM cards WHERE kind = 'mcp')",
        run,
      );
    },
    revoke(server: string): void {
      const pending = sql
        .all("SELECT * FROM mcp_approvals WHERE server = ? AND state = 'waiting'", server)
        .map(rowOf);
      pending.forEach((row) => set(row, 'declined'));
    },
    forget(ids: readonly string[]): void {
      ports.companions.forget(ids);
      for (const id of ids) {
        const row = get(id);
        if (!row) continue;
        const open = sql.all(
          "SELECT 1 FROM turns WHERE run = ? AND state IN ('new', 'ready', 'sent')",
          row.run,
        ).length > 0;
        if (open) {
          // Keep a minimal decision receipt so the same action cannot ask again after deletion.
          if (row.state === 'waiting') set(row, 'declined');
          sql.run("UPDATE mcp_approvals SET arguments = '{}' WHERE id = ?", id);
        } else sql.run('DELETE FROM mcp_approvals WHERE id = ?', id);
      }
    },
  };

  function decide(id: string, body: Record<string, unknown>): IMcpApprovalView {
    const approve = body['approve'];
    if (typeof approve !== 'boolean') refuse('invalid');
    if (!get(id)) return ports.companions.decide(id, approve);
    const decided = core.change(() => {
      const row = get(id) ?? refuse('not_found');
      if (row.state !== 'waiting') {
        if (approve === (row.state === 'approved')) return viewOf(row);
        return refuse('conflict');
      }
      const active = sql.all("SELECT 1 FROM turns WHERE run = ? AND state = 'sent'", row.run).length > 0;
      const state: Exclude<TState, 'waiting'> =
        !active || row.expiresAt <= core.now()
          ? 'expired'
          : approve && stillEnabled(row)
            ? 'approved'
            : 'declined';
      set(row, state);
      return viewOf(get(id) ?? row);
    });
    ports.turns.kick();
    return decided;
  }

  const feature = {
    name: 'mcp-approvals',
    tables: [[
      `CREATE TABLE mcp_approvals (
        id TEXT PRIMARY KEY, run TEXT NOT NULL, action TEXT NOT NULL, call TEXT NOT NULL,
        service TEXT NOT NULL, server TEXT NOT NULL, connection_id TEXT NOT NULL, url TEXT NOT NULL, tool TEXT NOT NULL,
        arguments TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('waiting','approved','declined','expired')),
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_at INTEGER,
        UNIQUE (run, action, call))`,
      "CREATE INDEX mcp_approvals_expiry ON mcp_approvals (expires_at) WHERE state = 'waiting'",
      `CREATE TABLE mcp_run_connections (
        run TEXT NOT NULL, server TEXT NOT NULL, connection_id TEXT NOT NULL,
        service TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (run, server)) WITHOUT ROWID`,
    ]],
    routes: {
      'POST /mcp-approvals/:id': ({ params, body }) => ({ approval: decide(params[0] ?? '', body) }),
    },
    wakeAt(): number | undefined {
      const at = sql.all("SELECT MIN(expires_at) AS at FROM mcp_approvals WHERE state = 'waiting'")[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    onWake(now: number) {
      core.change(() => {
        for (const row of sql
          .all("SELECT * FROM mcp_approvals WHERE state = 'waiting' AND expires_at <= ?", now)
          .map(rowOf)) set(row, 'expired');
      });
      ports.turns.kick();
    },
    export: () => ({ mcpApprovals: sql.all('SELECT * FROM mcp_approvals').map(rowOf).map(viewOf) }),
  } satisfies IFeature;
  return { port, feature };
}
