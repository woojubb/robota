import type { TSettlementRecord } from '../../domain/settlement.js';
import type { IRunEvent, IResourceEvent } from '../../contracts/index.js';
import type { IRecordStorage, IRecordTx } from '../../application/ports.js';
import type {
  IAccount,
  IApiKey,
  IConnection,
  IDayTotals,
  IProject,
  IRun,
  IRunRef,
  IWebhook,
} from '../../domain/records.js';
import { ACCOUNT_USAGE_PREFIX, RESERVATION_PREFIX } from '../../domain/records.js';
import { isActive } from '../../domain/run.js';
import { utf8Length } from '../../kernel/body.js';
import { createSerialQueue } from '../../kernel/serial.js';

interface IState {
  accounts: Map<string, IAccount>;
  settlements: Map<string, TSettlementRecord>;
  projects: Map<string, IProject>;
  keys: Map<string, IApiKey>;
  connections: Map<string, IConnection>;
  runs: Map<string, IRun>;
  retiredRuns: Map<string, string>;
  days: Map<string, IDayTotals>;
  events: IRunEvent[];
  resources: Map<string, IResourceEvent>;
  webhooks: Map<string, IWebhook>;
  banned: Map<string, true>;
}

/** Tests and trials. Transactions run one at a time; a throw undoes the writes, newest first. */
export class MemoryStorage implements IRecordStorage {
  private readonly state: IState = {
    accounts: new Map(),
    settlements: new Map(),
    projects: new Map(),
    keys: new Map(),
    connections: new Map(),
    runs: new Map(),
    retiredRuns: new Map(),
    days: new Map(),
    events: [],
    resources: new Map(),
    webhooks: new Map(),
    banned: new Map(),
  };
  private readonly serial = createSerialQueue();

  transaction<T>(fn: (tx: IRecordTx) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      const undo: (() => void)[] = [];
      try {
        return await fn(this.tx(undo));
      } catch (error) {
        for (const revert of undo.reverse()) revert();
        throw error;
      }
    });
  }

  private tx(undo: (() => void)[]): IRecordTx {
    const {
      accounts,
      settlements,
      projects,
      keys,
      connections,
      runs,
      retiredRuns,
      days,
      events,
      resources,
      webhooks,
      banned,
    } = this.state;
    const key = (...parts: string[]): string => parts.join('/');
    const write = <V>(map: Map<string, V>, at: string, value: V): void => {
      const had = map.has(at);
      const previous = map.get(at);
      undo.push(() => (had ? map.set(at, previous as V) : map.delete(at)));
      map.set(at, clone(value));
    };
    const remove = <V>(map: Map<string, V>, at: string): void => {
      if (!map.has(at)) return;
      const previous = map.get(at) as V;
      undo.push(() => void map.set(at, previous));
      map.delete(at);
    };
    const refs = (matching: IRun[], limit: number): IRunRef[] =>
      matching.slice(0, limit).map((run) => ({
        projectId: run.projectId,
        runId: run.id,
        ...(run.reserved ? { reserved: run.reserved } : {}),
      }));
    const all = (): IRun[] => [...runs.values()];
    return {
      getProject: async (id) => clone(projects.get(id)),
      putProject: async (project) => write(projects, project.id, project),
      listProjects: async () => [...projects.values()].sort(byCreated).map(clone),
      listProjectsByOwner: async (ownerId) =>
        [...projects.values()]
          .filter((project) => project.ownerId === ownerId)
          .sort(byCreated)
          .map(clone),
      getAccount: async (id) => clone(accounts.get(id)),
      findAccountByEmail: async (email) =>
        clone([...accounts.values()].find((account) => account.email === email)),
      putAccount: async (account) => write(accounts, account.id, account),
      listAccounts: async () => [...accounts.values()].sort(byCreated).map(clone),
      getSettlement: async (id, at) => clone(settlements.get(key(id, at))),
      putSettlement: async (id, at, value) => write(settlements, key(id, at), value),
      deleteAccount: async (id) => {
        for (const at of settlements.keys()) if (at.startsWith(`${id}/`)) remove(settlements, at);
        remove(accounts, id);
      },
      listUnconfirmedBefore: async (iso, limit) =>
        [...accounts.values()]
          .filter((account) => account.status === 'unconfirmed' && account.createdAt < iso)
          .sort(byCreated)
          .slice(0, limit)
          .map(clone),
      isBannedAddress: async (digest) => banned.has(digest),
      setBannedAddress: async (digest, on) =>
        on ? write(banned, digest, true) : remove(banned, digest),
      listBannedAddresses: async () => [...banned.keys()],
      getKey: async (projectId, id) => clone(keys.get(key(projectId, id))),
      putKey: async (apiKey) => write(keys, key(apiKey.projectId, apiKey.id), apiKey),
      findKeyByDigest: async (digest) =>
        clone([...keys.values()].find((apiKey) => apiKey.digest === digest)),
      listKeys: async (projectId) =>
        [...keys.values()]
          .filter((apiKey) => apiKey.projectId === projectId)
          .sort(byCreated)
          .map(clone),

      hasBlockingRun: async (projectId) =>
        [...runs.values()].some(
          (run) =>
            run.projectId === projectId &&
            (run.status === 'running' ||
              (run.reserved && (run.status === 'queued' || run.status === 'requires_action'))),
        ),
      deleteProject: async (id) => {
        remove(projects, id);
        for (const [at, apiKey] of [...keys]) if (apiKey.projectId === id) remove(keys, at);
        for (const [at, connection] of [...connections])
          if (connection.projectId === id) remove(connections, at);
        for (const [at, run] of [...runs]) if (run.projectId === id) remove(runs, at);
        for (const at of [...retiredRuns.keys()])
          if (at.startsWith(`${id}/`)) remove(retiredRuns, at);
        for (const at of [...days.keys()]) if (at.startsWith(`${id}/`)) remove(days, at);
        for (const at of resources.keys()) if (at.startsWith(`${id}/`)) remove(resources, at);
        remove(webhooks, id);
      },

      getConnection: async (projectId, name) => clone(connections.get(key(projectId, name))),
      putConnection: async (connection) =>
        write(connections, key(connection.projectId, connection.name), connection),
      deleteConnection: async (projectId, name) => {
        const at = key(projectId, name);
        const previous = connections.get(at);
        if (previous === undefined) return;
        undo.push(() => connections.set(at, previous));
        connections.delete(at);
      },
      listConnections: async (projectId) =>
        [...connections.values()]
          .filter((connection) => connection.projectId === projectId)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(clone),

      ownedConnectionBytes: async (ownerId) =>
        [...connections.values()]
          .filter((connection) => projects.get(connection.projectId)?.ownerId === ownerId)
          .reduce((sum, connection) => sum + utf8Length(JSON.stringify(connection)), 0),

      getRun: async (projectId, id) => clone(runs.get(key(projectId, id))),
      getRetiredRun: async (projectId, id) => retiredRuns.get(key(projectId, id)),
      countRetiredRuns: async (projectId) =>
        projectId === undefined
          ? retiredRuns.size
          : [...retiredRuns.keys()].filter((at) => at.startsWith(`${projectId}/`)).length,
      putRetiredRun: async (projectId, id, identity) =>
        write(retiredRuns, key(projectId, id), identity),
      putRun: async (run) => write(runs, key(run.projectId, run.id), run),
      listRuns: async (projectId, { limit, before }) =>
        all()
          .filter(
            (run) =>
              run.projectId === projectId && (before === undefined || newerFirst(run, before) > 0),
          )
          .sort((a, b) => newerFirst(a, b))
          .slice(0, limit)
          .map(clone),
      countActiveRuns: async (projectId) =>
        all().filter((run) => run.projectId === projectId && isActive(run)).length,
      countAllActiveRuns: async (reserved) =>
        all().filter(
          (run) => isActive(run) && (reserved === undefined || !!run.reserved === reserved),
        ).length,
      activeReservations: async (ownerId) =>
        all()
          .filter(
            (run) =>
              run.reserved && isActive(run) && projects.get(run.projectId)?.ownerId === ownerId,
          )
          .map((run) => ({
            projectId: run.projectId,
            capability: run.capability,
            held: run.status === 'running' ? (run.reservedAllowance ?? 0) : 0,
          })),
      sumOwnedDay: async (day, capability) =>
        [...days.entries()]
          .filter(
            ([at]) =>
              at.startsWith(ACCOUNT_USAGE_PREFIX) &&
              at.slice(at.indexOf('/') + 1) === key(day, capability),
          )
          .reduce((sum, [, totals]) => sum + totals.units, 0),
      countOwnedRuns: async (day) =>
        [...days.entries()]
          .filter(([at]) => at.startsWith(ACCOUNT_USAGE_PREFIX) && at.split('/')[1] === day)
          .reduce((sum, [, totals]) => sum + totals.runs, 0),
      dropOwnedDaysBefore: async (day) => {
        for (const at of [...days.keys()])
          if (
            (at.startsWith(ACCOUNT_USAGE_PREFIX) || at.startsWith(RESERVATION_PREFIX)) &&
            (at.split('/')[1] ?? '') < day
          )
            remove(days, at);
      },
      finishedBefore: async (iso, limit) =>
        refs(
          all()
            .filter((run) => run.finishedAt !== undefined && run.finishedAt < iso)
            .sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? '')),
          limit,
        ),
      endUserRuns: async (projectId, endUserId, limit) =>
        refs(
          all().filter((run) => run.projectId === projectId && run.endUserId === endUserId),
          limit,
        ),
      deleteRun: async (projectId, runId) => remove(runs, key(projectId, runId)),
      queuedBefore: async (iso, limit) =>
        refs(
          all()
            .filter((run) => run.status === 'queued' && run.queuedAt < iso)
            .sort(byCreated),
          limit,
        ),
      leaseExpiredBefore: async (iso, limit) =>
        refs(
          all()
            .filter(
              (run) =>
                run.status === 'running' && run.lease !== undefined && run.lease.expiresAt < iso,
            )
            .sort(byCreated),
          limit,
        ),
      actionExpiredBefore: async (iso, limit) =>
        refs(
          all()
            .filter(
              (run) =>
                run.status === 'requires_action' &&
                run.action !== undefined &&
                run.action.expiresAt < iso,
            )
            .sort(byCreated),
          limit,
        ),
      getDay: async (projectId, day, capability) => ({
        ...(days.get(key(projectId, day, capability)) ?? { units: 0, runs: 0 }),
      }),
      putDay: async (projectId, day, capability, totals) =>
        write(days, key(projectId, day, capability), totals),
      listDay: async (projectId, day) => {
        const prefix = key(projectId, day) + '/';
        return Object.fromEntries(
          [...days.entries()]
            .filter(([at]) => at.startsWith(prefix))
            .map(([at, totals]) => [at.slice(prefix.length), { ...totals }]),
        );
      },
      getResource: async (projectId, id) => clone(resources.get(key(projectId, id))),
      putResource: async (projectId, event) => write(resources, key(projectId, event.id), event),
      visitResources: async (projectId, from, through, visit) => {
        for (const e of events) {
          if (
            e.projectId === projectId &&
            e.type === 'run.finished' &&
            e.at >= from &&
            e.at <= through
          )
            visit(clone(e));
        }
        for (const [id, e] of resources) {
          if (id.startsWith(projectId + '/') && e.at >= from && e.at <= through) visit(clone(e));
        }
      },
      appendEvent: async (event) => {
        events.push({ ...clone(event), seq: events.length + 1 });
        undo.push(() => void events.pop());
      },
      readEvents: async (after, limit) =>
        events
          .filter((event) => event.seq > after)
          .slice(0, limit)
          .map(clone),
      getWebhook: async (projectId) => clone(webhooks.get(projectId)),
      putWebhook: async (webhook) => write(webhooks, webhook.projectId, webhook),
      deleteWebhook: async (projectId) => {
        const previous = webhooks.get(projectId);
        if (!previous) return;
        undo.push(() => webhooks.set(projectId, previous));
        webhooks.delete(projectId);
      },
      listWebhooks: async () => [...webhooks.values()].map(clone),
      readProjectEvents: async (projectId, after, limit) =>
        events
          .filter((event) => event.seq > after && event.projectId === projectId)
          .slice(0, limit)
          .map(clone),
      lastEventSeq: async () => events.length,
    };
  }
}

/** Listing order: newest `createdAt` first, then the larger id. Positive when `a` comes after `b`. */
function newerFirst(
  a: { createdAt: string; id: string },
  b: { createdAt: string; id: string },
): number {
  return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}
const byCreated = (a: { createdAt: string }, b: { createdAt: string }): number =>
  a.createdAt.localeCompare(b.createdAt);
function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}
