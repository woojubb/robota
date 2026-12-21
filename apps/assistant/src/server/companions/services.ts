/** Person-owned metadata and one-shot jobs for read-only tools on a paired computer. */
import type { IAgentTool } from '@robota-sdk/agent-platform-robota/contract';
import { cut, numberOf, oneLine, randomId, textOf, visible, type TRow } from '@robota-sdk/service-kit';

import type {
  ICompanionJob,
  ICompanionServiceView,
  ICompanionTool,
  IMcpApprovalView,
} from '../../shared/contract';
import { words } from '../messages/thread';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { ICompanionServices, IPorts } from '../person/ports';

const ALIAS = /^[a-z][a-z0-9-]{0,31}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const TOOL = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u;
const ATTEMPT = /^[A-Za-z0-9_-]{22}$/u;
const MAX_SERVICES = 8;
const MAX_TOOLS = 16;
const MAX_SCHEMA_BYTES = 6_000;
const MAX_CATALOG_BYTES = 48 * 1_024;
const MAX_ARGUMENT_BYTES = 8_192;
const MAX_OUTPUT_BYTES = 16 * 1_024;
const DECISION_MS = 60 * 60_000;
const JOB_MS = 2 * 60_000;
const RECEIPT_MS = 30 * 86_400_000;
const MAX_WAITING = 8;

export const COMPANION_SERVICE_TABLES = [[
  `CREATE TABLE companion_services (
    id TEXT PRIMARY KEY, alias TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
    companion_id TEXT NOT NULL, manifest_digest TEXT NOT NULL, tools TEXT NOT NULL,
    enabled_tools TEXT NOT NULL, checked_at INTEGER NOT NULL, used_at INTEGER)`,
  `CREATE TABLE companion_run_services (
    run TEXT NOT NULL, alias TEXT NOT NULL, service_id TEXT NOT NULL,
    companion_id TEXT NOT NULL, manifest_digest TEXT NOT NULL,
    tools TEXT NOT NULL, enabled_tools TEXT NOT NULL,
    PRIMARY KEY (run, alias)) WITHOUT ROWID`,
  `CREATE TABLE companion_approvals (
    id TEXT PRIMARY KEY, run TEXT NOT NULL, action TEXT NOT NULL, call TEXT NOT NULL,
    alias TEXT NOT NULL, service_id TEXT NOT NULL, tool TEXT NOT NULL,
    arguments TEXT NOT NULL, state TEXT NOT NULL
      CHECK (state IN ('waiting','approved','declined','expired')),
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_at INTEGER,
    UNIQUE (run, action, call))`,
  "CREATE INDEX companion_approvals_waiting ON companion_approvals (expires_at) WHERE state = 'waiting'",
  `CREATE TABLE companion_jobs (
    id TEXT PRIMARY KEY, run TEXT NOT NULL, action TEXT NOT NULL, call TEXT NOT NULL,
    alias TEXT NOT NULL, service_id TEXT NOT NULL, companion_id TEXT NOT NULL,
    manifest_digest TEXT NOT NULL, tool TEXT NOT NULL, arguments TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','claimed','completed','unknown','cancelled')),
    attempt_id TEXT, expires_at INTEGER NOT NULL, output TEXT, is_error INTEGER,
    UNIQUE (run, action, call))`,
  "CREATE INDEX companion_jobs_pending ON companion_jobs (companion_id, expires_at) WHERE state = 'queued'",
]] as const;

type TApprovalState = IMcpApprovalView['state'];
type TJobState = 'queued' | 'claimed' | 'completed' | 'unknown' | 'cancelled';
type TDevice = { id: string; name: string };

interface IApproval {
  id: string;
  run: string;
  action: string;
  call: string;
  alias: string;
  serviceId: string;
  tool: string;
  arguments: Record<string, unknown>;
  state: TApprovalState;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
}

interface IJob {
  id: string;
  run: string;
  action: string;
  call: string;
  alias: string;
  serviceId: string;
  companionId: string;
  manifestDigest: string;
  tool: string;
  arguments: Record<string, unknown>;
  state: TJobState;
  attemptId?: string;
  expiresAt: number;
  output?: string;
  isError?: boolean;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** A schema can describe arguments, but cannot import remote references or exhaust a model request. */
function checkedSchema(value: unknown): Record<string, unknown> {
  if (!object(value) || value['type'] !== 'object' || bytes(value) > MAX_SCHEMA_BYTES) refuse('invalid');
  const inspect = (part: unknown, depth: number): void => {
    if (depth > 8) refuse('invalid');
    if (Array.isArray(part)) {
      if (part.length > 32) refuse('invalid');
      part.forEach((item) => inspect(item, depth + 1));
    } else if (object(part)) {
      if (Object.keys(part).length > 40 || '$ref' in part || '$defs' in part ||
          'pattern' in part || 'patternProperties' in part) refuse('invalid');
      Object.entries(part).forEach(([key, item]) => {
        if (key.length > 100) refuse('invalid');
        inspect(item, depth + 1);
      });
    } else if (typeof part === 'string') {
      if (part.length > 500) refuse('invalid');
    } else if (part !== null && typeof part !== 'number' && typeof part !== 'boolean') {
      refuse('invalid');
    }
  };
  inspect(value, 0);
  return value;
}

function checkedTools(value: unknown): ICompanionTool[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TOOLS ||
      bytes(value) > MAX_CATALOG_BYTES) refuse('invalid');
  const names = new Set<string>();
  return value.map((entry: unknown) => {
    if (!object(entry) || typeof entry['name'] !== 'string' || !TOOL.test(entry['name']) ||
        names.has(entry['name']) || entry['readOnly'] !== true) refuse('invalid');
    names.add(entry['name']);
    const description = entry['description'];
    if (typeof description !== 'string') refuse('invalid');
    return {
      name: entry['name'],
      description: cut(oneLine(visible(description)), 300),
      inputSchema: checkedSchema(entry['inputSchema']),
      readOnly: true as const,
    };
  });
}

const toolName = (alias: string, index: number): string => `companion_${alias}_${index}`;

function serviceOf(row: TRow): ICompanionServiceView {
  const used = row['used_at'];
  return {
    id: textOf(row, 'id'),
    alias: textOf(row, 'alias'),
    displayName: textOf(row, 'display_name'),
    companionId: textOf(row, 'companion_id'),
    companionName: textOf(row, 'companion_name'),
    ...(row['companion_last_seen_at'] === null ? {} : {
      companionLastSeenAt: new Date(numberOf(row, 'companion_last_seen_at')).toISOString(),
    }),
    manifestDigest: textOf(row, 'manifest_digest'),
    state: used === null ? 'discovered' : 'responded',
    tools: JSON.parse(textOf(row, 'tools')) as ICompanionTool[],
    enabledTools: JSON.parse(textOf(row, 'enabled_tools')) as string[],
    checkedAt: new Date(numberOf(row, 'checked_at')).toISOString(),
    ...(used === null ? {} : { lastUsedAt: new Date(numberOf(row, 'used_at')).toISOString() }),
  };
}

const approvalOf = (row: TRow): IApproval => ({
  id: textOf(row, 'id'), run: textOf(row, 'run'), action: textOf(row, 'action'),
  call: textOf(row, 'call'), alias: textOf(row, 'alias'),
  serviceId: textOf(row, 'service_id'), tool: textOf(row, 'tool'),
  arguments: JSON.parse(textOf(row, 'arguments')) as Record<string, unknown>,
  state: textOf(row, 'state') as TApprovalState,
  createdAt: numberOf(row, 'created_at'), expiresAt: numberOf(row, 'expires_at'),
  ...(row['decided_at'] === null ? {} : { decidedAt: numberOf(row, 'decided_at') }),
});

const jobOf = (row: TRow): IJob => ({
  id: textOf(row, 'id'), run: textOf(row, 'run'), action: textOf(row, 'action'),
  call: textOf(row, 'call'), alias: textOf(row, 'alias'),
  serviceId: textOf(row, 'service_id'), companionId: textOf(row, 'companion_id'),
  manifestDigest: textOf(row, 'manifest_digest'), tool: textOf(row, 'tool'),
  arguments: JSON.parse(textOf(row, 'arguments')) as Record<string, unknown>,
  state: textOf(row, 'state') as TJobState,
  ...(row['attempt_id'] === null ? {} : { attemptId: textOf(row, 'attempt_id') }),
  expiresAt: numberOf(row, 'expires_at'),
  ...(row['output'] === null ? {} : { output: textOf(row, 'output') }),
  ...(row['is_error'] === null ? {} : { isError: row['is_error'] === 1 }),
});

export function createCompanionServices(
  core: ICore,
  ports: IPorts,
  authenticate: (token: unknown) => Promise<TDevice>,
) {
  const { sql } = core;
  const listed = (): ICompanionServiceView[] => sql.all(
    `SELECT s.*, c.name AS companion_name, c.last_seen_at AS companion_last_seen_at FROM companion_services s
     JOIN companions c ON c.id = s.companion_id ORDER BY s.alias`,
  ).map(serviceOf);
  const byId = (id: string) => listed().find((service) => service.id === id);
  const byAlias = (alias: string) => listed().find((service) => service.alias === alias);
  const approval = (run: string, action: string, call: string) => sql.all(
    'SELECT * FROM companion_approvals WHERE run = ? AND action = ? AND call = ?', run, action, call,
  ).map(approvalOf)[0];
  const approvalById = (id: string) => sql.all(
    'SELECT * FROM companion_approvals WHERE id = ?', id,
  ).map(approvalOf)[0];
  const job = (run: string, action: string, call: string) => sql.all(
    'SELECT * FROM companion_jobs WHERE run = ? AND action = ? AND call = ?', run, action, call,
  ).map(jobOf)[0];
  const jobById = (id: string) => sql.all('SELECT * FROM companion_jobs WHERE id = ?', id).map(jobOf)[0];
  const pinned = (run: string) => sql.all('SELECT * FROM companion_run_services WHERE run = ?', run);
  const source = (run: string, name: string): { row: TRow; tool: ICompanionTool } | undefined => {
    for (const row of pinned(run)) {
      const tools = JSON.parse(textOf(row, 'tools')) as ICompanionTool[];
      const index = tools.findIndex((_, at) => toolName(textOf(row, 'alias'), at) === name);
      if (index >= 0 && tools[index]) return { row, tool: tools[index] };
    }
    return undefined;
  };
  const current = (row: TRow): boolean => {
    const service = byAlias(textOf(row, 'alias'));
    return service?.id === row['service_id'] &&
      service.companionId === row['companion_id'] &&
      service.manifestDigest === row['manifest_digest'] &&
      JSON.stringify(service.enabledTools) === row['enabled_tools'];
  };
  const viewApproval = (row: IApproval): IMcpApprovalView => ({
    id: row.id, service: byAlias(row.alias)?.displayName ?? row.alias,
    server: row.alias, url: 'On your paired computer', tool: row.tool,
    arguments: row.arguments, state: row.state,
    createdAt: new Date(row.createdAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
    ...(row.decidedAt === undefined ? {} : { decidedAt: new Date(row.decidedAt).toISOString() }),
    method: 'companion',
  });
  const setApproval = (row: IApproval, state: Exclude<TApprovalState, 'waiting'>): void => {
    sql.run(
      "UPDATE companion_approvals SET state = ?, decided_at = ? WHERE id = ? AND state = 'waiting'",
      state, core.now(), row.id,
    );
    ports.thread.refresh('mcp', row.id);
  };
  const revoke = (alias: string): void => {
    for (const row of sql.all(
      "SELECT * FROM companion_approvals WHERE alias = ? AND state = 'waiting'", alias,
    ).map(approvalOf)) setApproval(row, 'declined');
    sql.run(
      "UPDATE companion_jobs SET state = 'cancelled', output = 'Connection was removed', is_error = 1 WHERE alias = ? AND state = 'queued'",
      alias,
    );
    sql.run(
      "UPDATE companion_jobs SET state = 'unknown', output = 'A local read may have happened before the connection was removed', is_error = 1 WHERE alias = ? AND state = 'claimed'",
      alias,
    );
  };

  const port: ICompanionServices = {
    byAlias,
    forRun: () => listed().filter(({ enabledTools }) => enabledTools.length > 0).map((service) => ({
      alias: service.alias,
      tools: service.tools.flatMap((tool, index): IAgentTool[] =>
        service.enabledTools.includes(tool.name) ? [{
          name: toolName(service.alias, index),
          description: `Read ${tool.name} from ${service.displayName} on the person's paired computer. This exact request requires the person's approval. ${tool.description}`,
          parameters: tool.inputSchema,
        }] : [],
      ),
    })),
    snapshot(run, aliases) {
      for (const alias of aliases) {
        const service = byAlias(alias);
        if (!service || service.enabledTools.length === 0) throw new Error('A companion service changed while composing');
        const known = pinned(run).find((row) => row['alias'] === alias);
        if (known) {
          if (known['service_id'] !== service.id || known['manifest_digest'] !== service.manifestDigest)
            throw new Error('A run changed its companion service');
          continue;
        }
        sql.run(
          `INSERT INTO companion_run_services
            (run, alias, service_id, companion_id, manifest_digest, tools, enabled_tools)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          run, alias, service.id, service.companionId, service.manifestDigest,
          JSON.stringify(service.tools), JSON.stringify(service.enabledTools),
        );
      }
    },
    current: (run) => pinned(run).every(current),
    handles: (run, name) => source(run, name) !== undefined,
    ensure(run, action, expiresAt, call) {
      const found = source(run, call.name);
      if (!found) return true;
      const { row, tool } = found;
      let one = approval(run, action, call.id);
      const now = core.now();
      if (!one) {
        const waiting = numberOf(sql.all(
          "SELECT COUNT(*) AS n FROM companion_approvals WHERE state = 'waiting'",
        )[0] ?? {}, 'n');
        const deadline = Math.min(Date.parse(expiresAt) || now, now + DECISION_MS);
        const allowed = current(row) &&
          (JSON.parse(textOf(row, 'enabled_tools')) as string[]).includes(tool.name) &&
          object(call.arguments) && bytes(call.arguments) <= MAX_ARGUMENT_BYTES;
        one = {
          id: core.newId(), run, action, call: call.id, alias: textOf(row, 'alias'),
          serviceId: textOf(row, 'service_id'), tool: tool.name,
          arguments: call.arguments,
          state: allowed && waiting < MAX_WAITING && deadline > now ? 'waiting' : 'declined',
          createdAt: now, expiresAt: deadline,
          ...(allowed && waiting < MAX_WAITING && deadline > now ? {} : { decidedAt: now }),
        };
        sql.run(
          `INSERT INTO companion_approvals
            (id, run, action, call, alias, service_id, tool, arguments, state, created_at, expires_at, decided_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          one.id, run, action, call.id, one.alias, one.serviceId, tool.name,
          JSON.stringify(one.arguments), one.state, now, deadline, one.decidedAt ?? null,
        );
        if (one.state === 'waiting') ports.thread.add({
          who: 'assistant', cause: 'notice',
          text: words[ports.profile.locale()].mcpApproval,
          turn: ports.turns.view()?.id, cards: [{ kind: 'mcp', id: one.id }],
          deliver: { urgency: 'own' },
        });
      }
      if (one.state === 'waiting') {
        if (one.expiresAt <= now || !current(row))
          setApproval(one, current(row) ? 'expired' : 'declined');
        else return false;
      }
      const decided = approval(run, action, call.id);
      if (decided?.state !== 'approved') return true;
      if (!current(row)) return true;
      let queued = job(run, action, call.id);
      if (!queued) {
        const deadline = Math.min(one.expiresAt, now + JOB_MS);
        const id = core.newId();
        sql.run(
          `INSERT INTO companion_jobs
            (id, run, action, call, alias, service_id, companion_id, manifest_digest,
             tool, arguments, state, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, run, action, call.id, one.alias, one.serviceId,
          textOf(row, 'companion_id'), textOf(row, 'manifest_digest'), tool.name,
          JSON.stringify(one.arguments), 'queued', deadline,
        );
        queued = job(run, action, call.id);
      }
      if (!queued) throw new Error('A companion job was not kept');
      if ((queued.state === 'queued' || queued.state === 'claimed') && queued.expiresAt <= now) {
        sql.run(
          "UPDATE companion_jobs SET state = 'unknown', output = 'The paired computer did not return a confirmed result', is_error = 1 WHERE id = ?",
          queued.id,
        );
        return true;
      }
      return queued.state !== 'queued' && queued.state !== 'claimed';
    },
    result(run, action, call) {
      const found = source(run, call.name);
      if (!found) throw new Error('A companion call has no pinned source');
      const one = approval(run, action, call.id);
      const done = job(run, action, call.id);
      const valid = current(found.row) && one?.state === 'approved';
      const answer = valid && done?.state === 'completed'
        ? { output: done.output ?? '', isError: done.isError === true }
        : { output: done?.state === 'unknown'
          ? done.attemptId
            ? 'The paired computer may have performed this read, but its result is unknown. Check the local service before requesting it again.'
            : 'The paired computer did not claim this read. Start robota desk serve on the paired computer, then make a new request.'
          : 'The local service call was not approved or its connection changed.', isError: true };
      return {
        toolCallId: call.id,
        output: valid && !answer.isError
          ? `Source: ${byAlias(textOf(found.row, 'alias'))?.displayName ?? textOf(found.row, 'alias')} on the paired computer.\n${answer.output}`
          : answer.output,
        ...(answer.isError ? { isError: true as const } : {}),
        changed: false, refused: answer.isError,
        external: done?.state === 'completed' || done?.state === 'unknown',
        entries: [], memories: [], actions: [],
      };
    },
    approvalView: (id) => {
      const row = approvalById(id);
      return row && viewApproval(row);
    },
    decide(id, approve) {
      const result = core.change(() => {
        const row = approvalById(id) ?? refuse('not_found');
        if (row.state !== 'waiting') {
          if (approve === (row.state === 'approved')) return viewApproval(row);
          return refuse('conflict');
        }
        const active = sql.all("SELECT 1 FROM turns WHERE run = ? AND state = 'sent'", row.run).length > 0;
        const service = byAlias(row.alias);
        const state: Exclude<TApprovalState, 'waiting'> =
          !active || row.expiresAt <= core.now() ? 'expired'
            : approve && service?.id === row.serviceId &&
              service.enabledTools.includes(row.tool) ? 'approved' : 'declined';
        setApproval(row, state);
        return viewApproval(approvalById(id) ?? row);
      });
      ports.turns.kick();
      return result;
    },
    cancelRun(run) {
      for (const row of sql.all(
        "SELECT * FROM companion_approvals WHERE run = ? AND state = 'waiting'", run,
      ).map(approvalOf)) setApproval(row, 'expired');
      sql.run(
        "UPDATE companion_jobs SET state = 'cancelled', output = 'The turn ended', is_error = 1 WHERE run = ? AND state = 'queued'",
        run,
      );
      sql.run(
        "UPDATE companion_jobs SET state = 'unknown', output = 'The paired computer may have performed a read before the turn ended', is_error = 1 WHERE run = ? AND state = 'claimed'",
        run,
      );
    },
    finishRun: (run) => sql.run('DELETE FROM companion_run_services WHERE run = ?', run),
    revoke,
    revokeDevice(id) {
      const aliases = sql.all('SELECT alias FROM companion_services WHERE companion_id = ?', id)
        .map((row) => textOf(row, 'alias'));
      aliases.forEach(revoke);
      sql.run('DELETE FROM companion_services WHERE companion_id = ?', id);
      return aliases;
    },
    forget(ids) {
      for (const id of ids) {
        const row = approvalById(id);
        if (!row) continue;
        const open = sql.all(
          "SELECT 1 FROM turns WHERE run = ? AND state IN ('new', 'ready', 'sent')", row.run,
        ).length > 0;
        if (open) {
          if (row.state === 'waiting') setApproval(row, 'declined');
          sql.run("UPDATE companion_approvals SET arguments = '{}' WHERE id = ?", id);
        } else sql.run('DELETE FROM companion_approvals WHERE id = ?', id);
      }
    },
    successfulSources(run) {
      const aliases = new Set(sql.all(
        "SELECT alias FROM companion_jobs WHERE run = ? AND state = 'completed' AND is_error = 0",
        run,
      ).map((row) => textOf(row, 'alias')));
      return [...aliases].map((alias) => byAlias(alias)?.displayName ?? alias);
    },
  };

  const feature = {
    name: 'companion-services',
    tables: COMPANION_SERVICE_TABLES,
    routes: {
      'GET /companion-services': ({ session }) => {
        if (!session) refuse('forbidden');
        return { services: listed() };
      },
      'PATCH /companion-services/:id': ({ session, params: [id = ''], body }) => {
        if (!session) refuse('forbidden');
        const selected = body['enabledTools'];
        if (!Array.isArray(selected) || selected.some((name) => typeof name !== 'string') ||
            new Set(selected).size !== selected.length) refuse('invalid');
        let changed: string | undefined;
        const service = core.change(() => {
          const existing = byId(id) ?? refuse('not_found');
          const allowed = new Set(existing.tools.map(({ name }) => name));
          if (selected.some((name) => !allowed.has(name))) refuse('invalid');
          const enabled = existing.tools.map(({ name }) => name).filter((name) => selected.includes(name));
          if (JSON.stringify(enabled) !== JSON.stringify(existing.enabledTools)) {
            sql.run('UPDATE companion_services SET enabled_tools = ? WHERE id = ?', JSON.stringify(enabled), id);
            revoke(existing.alias);
            changed = existing.alias;
          }
          return byId(id) ?? refuse('not_found');
        });
        if (changed) {
          ports.turns.connectionChanged(changed);
          ports.turns.kick();
        }
        return { service };
      },
      'DELETE /companion-services/:id': ({ session, params: [id = ''] }) => {
        if (!session) refuse('forbidden');
        let changed: string | undefined;
        core.change(() => {
          const existing = byId(id);
          if (!existing) return;
          revoke(existing.alias);
          sql.run('DELETE FROM companion_services WHERE id = ?', id);
          changed = existing.alias;
        });
        if (changed) {
          ports.turns.connectionChanged(changed);
          ports.turns.kick();
        }
        return { removed: true as const };
      },
      'POST /companion-service': async ({ session, body }) => {
        if (session) refuse('forbidden');
        const device = await authenticate(body['token']);
        const alias = body['alias'];
        const displayName = body['displayName'];
        const manifestDigest = body['manifestDigest'];
        if (typeof alias !== 'string' || !ALIAS.test(alias) ||
            typeof displayName !== 'string' || displayName.trim() !== displayName ||
            !displayName || displayName.length > 80 || oneLine(visible(displayName)) !== displayName ||
            typeof manifestDigest !== 'string' || !DIGEST.test(manifestDigest) ||
            ports.connections.byName(alias)) refuse('invalid');
        const tools = checkedTools(body['tools']);
        let changed: string | undefined;
        const service = core.change(() => {
          if (ports.connections.byName(alias)) refuse('conflict');
          const existing = byAlias(alias);
          if (existing && existing.companionId !== device.id) refuse('conflict');
          if (!existing && listed().length >= MAX_SERVICES) refuse('full');
          if (existing && existing.manifestDigest === manifestDigest &&
              JSON.stringify(existing.tools) === JSON.stringify(tools)) return existing;
          if (existing) {
            revoke(alias);
            sql.run(
              `UPDATE companion_services SET display_name = ?, manifest_digest = ?, tools = ?,
                 enabled_tools = '[]', checked_at = ?, used_at = NULL WHERE id = ?`,
              displayName, manifestDigest, JSON.stringify(tools), core.now(), existing.id,
            );
            changed = alias;
            return byId(existing.id) ?? refuse('unavailable');
          }
          const id = core.newId();
          sql.run(
            `INSERT INTO companion_services
              (id, alias, display_name, companion_id, manifest_digest, tools, enabled_tools, checked_at)
             VALUES (?, ?, ?, ?, ?, ?, '[]', ?)`,
            id, alias, displayName, device.id, manifestDigest, JSON.stringify(tools), core.now(),
          );
          return byId(id) ?? refuse('unavailable');
        });
        if (changed) {
          ports.turns.connectionChanged(changed);
          ports.turns.kick();
        }
        return { service };
      },
      'POST /companion-job-claim': async ({ session, body }) => {
        if (session) refuse('forbidden');
        const device = await authenticate(body['token']);
        const claimed = core.change((): ICompanionJob | null => {
          const row = sql.all(
            `SELECT * FROM companion_jobs WHERE companion_id = ? AND state = 'queued'
             AND expires_at > ? ORDER BY expires_at, id LIMIT 1`, device.id, core.now(),
          )[0];
          if (!row) return null;
          const one = jobOf(row);
          const service = byAlias(one.alias);
          const approved = approval(one.run, one.action, one.call);
          if (service?.id !== one.serviceId || service.manifestDigest !== one.manifestDigest ||
              !service.enabledTools.includes(one.tool) || approved?.state !== 'approved') {
            sql.run(
              "UPDATE companion_jobs SET state = 'cancelled', output = 'Permission changed', is_error = 1 WHERE id = ?",
              one.id,
            );
            return null;
          }
          const attemptId = randomId(16);
          const expiresAt = Math.min(approved.expiresAt, core.now() + JOB_MS);
          sql.run(
            "UPDATE companion_jobs SET state = 'claimed', attempt_id = ?, expires_at = ? WHERE id = ?",
            attemptId, expiresAt, one.id,
          );
          return {
            id: one.id, service: one.alias, manifestDigest: one.manifestDigest,
            tool: one.tool, arguments: one.arguments, attemptId,
            expiresAt: new Date(expiresAt).toISOString(),
          };
        });
        if (!claimed) ports.turns.kick();
        return { job: claimed };
      },
      'POST /companion-job-complete/:id': async ({ session, params: [id = ''], body }) => {
        if (session) refuse('forbidden');
        const device = await authenticate(body['token']);
        const attemptId = body['attemptId'];
        const output = body['output'];
        const isError = body['isError'] ?? false;
        if (typeof attemptId !== 'string' || !ATTEMPT.test(attemptId) ||
            typeof output !== 'string' || new TextEncoder().encode(output).length > MAX_OUTPUT_BYTES ||
            typeof isError !== 'boolean') refuse('invalid');
        const outcome = core.change(() => {
          const one = jobById(id) ?? refuse('not_found');
          if (one.companionId !== device.id || one.attemptId !== attemptId) refuse('forbidden');
          if (one.state === 'completed') {
            if (one.output === output && one.isError === isError) return 'accepted';
            refuse('conflict');
          }
          if (one.state !== 'claimed' || one.expiresAt <= core.now()) refuse('conflict');
          const service = byAlias(one.alias);
          const approved = approval(one.run, one.action, one.call);
          if (service?.id !== one.serviceId || service.manifestDigest !== one.manifestDigest ||
              !service.enabledTools.includes(one.tool) || approved?.state !== 'approved') {
            sql.run(
              "UPDATE companion_jobs SET state = 'unknown', output = 'Permission changed during a local read', is_error = 1 WHERE id = ?",
              id,
            );
            return 'conflict';
          }
          sql.run(
            "UPDATE companion_jobs SET state = 'completed', output = ?, is_error = ? WHERE id = ?",
            output, isError ? 1 : 0, id,
          );
          if (!isError) sql.run('UPDATE companion_services SET used_at = ? WHERE id = ?', core.now(), service.id);
          return 'accepted';
        });
        ports.turns.kick();
        if (outcome === 'conflict') refuse('conflict');
        return { accepted: true as const };
      },
    },
    wakeAt(): number | undefined {
      const at = sql.all(
        `SELECT MIN(at) AS at FROM (
          SELECT expires_at AS at FROM companion_approvals WHERE state = 'waiting'
          UNION ALL SELECT expires_at AS at FROM companion_jobs WHERE state IN ('queued','claimed')
          UNION ALL SELECT expires_at + ? AS at FROM companion_jobs
            WHERE state IN ('completed','unknown','cancelled'))`, RECEIPT_MS,
      )[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    onWake(now: number) {
      core.change(() => {
        for (const row of sql.all(
          "SELECT * FROM companion_approvals WHERE state = 'waiting' AND expires_at <= ?", now,
        ).map(approvalOf)) setApproval(row, 'expired');
        sql.run(
          `UPDATE companion_jobs SET state = 'unknown',
             output = 'The paired computer did not return a confirmed result', is_error = 1
           WHERE state IN ('queued','claimed') AND expires_at <= ?`, now,
        );
        sql.run(
          "DELETE FROM companion_jobs WHERE state IN ('completed','unknown','cancelled') AND expires_at + ? <= ?",
          RECEIPT_MS, now,
        );
      });
      ports.turns.kick();
    },
    export: () => ({ companionServices: listed() }),
  } satisfies IFeature;
  return { port, feature };
}
