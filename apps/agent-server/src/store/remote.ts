import type {
  IAdmission,
  IKeyRecord,
  IProjectRecord,
  IRunRecord,
  IRunRef,
  ISettlement,
  IUsageTotals,
  TAdmitOutcome,
} from '../platform/records.js';
import type { IPlatformStore } from '../platform/store.js';

/** The store methods a remote host may execute; anything else is refused before it reaches the store. */
export const STORE_METHODS = [
  'ping',
  'putProject',
  'getProject',
  'listProjects',
  'putKey',
  'getKey',
  'findKeyByDigest',
  'listKeys',
  'admitRun',
  'getRun',
  'listRuns',
  'claimRun',
  'requestCancel',
  'settleRun',
  'findStuckRuns',
  'usageForDay',
] as const satisfies readonly (keyof IPlatformStore)[];
export type TStoreMethod = (typeof STORE_METHODS)[number];

/** Run one store call on the host that owns the data; used by the host's RPC endpoint. */
export async function executeStoreCall(
  store: IPlatformStore,
  method: string,
  args: unknown[],
): Promise<unknown> {
  if (!(STORE_METHODS as readonly string[]).includes(method))
    throw new Error('Unknown store method');
  const fn = store[method as TStoreMethod] as (...a: unknown[]) => Promise<unknown>;
  // JSON has no undefined, so a missing optional argument arrives as null.
  return (
    (await fn.apply(
      store,
      args.map((arg) => (arg === null ? undefined : arg)),
    )) ?? null
  );
}

/** The container-side adapter: every call is one request to the host that owns the data. */
export class RemoteStore implements IPlatformStore {
  constructor(
    private readonly url: string,
    private readonly doFetch: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private async call<T>(method: TStoreMethod, ...args: unknown[]): Promise<T> {
    const response = await this.doFetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, args }),
    });
    if (!response.ok) throw new Error(`Store call ${method} failed with ${response.status}`);
    const { result } = (await response.json()) as { result: T | null };
    return (result === null ? undefined : result) as T;
  }

  ping(): Promise<void> {
    return this.call('ping');
  }
  putProject(project: IProjectRecord): Promise<void> {
    return this.call('putProject', project);
  }
  getProject(id: string): Promise<IProjectRecord | undefined> {
    return this.call('getProject', id);
  }
  async listProjects(): Promise<IProjectRecord[]> {
    return (await this.call<IProjectRecord[]>('listProjects')) ?? [];
  }
  putKey(key: IKeyRecord): Promise<void> {
    return this.call('putKey', key);
  }
  getKey(projectId: string, id: string): Promise<IKeyRecord | undefined> {
    return this.call('getKey', projectId, id);
  }
  findKeyByDigest(digest: string): Promise<IKeyRecord | undefined> {
    return this.call('findKeyByDigest', digest);
  }
  async listKeys(projectId: string): Promise<IKeyRecord[]> {
    return (await this.call<IKeyRecord[]>('listKeys', projectId)) ?? [];
  }
  admitRun(run: IRunRecord, admission: IAdmission): Promise<TAdmitOutcome> {
    return this.call('admitRun', run, admission);
  }
  getRun(projectId: string, runId: string): Promise<IRunRecord | undefined> {
    return this.call('getRun', projectId, runId);
  }
  async listRuns(projectId: string, limit: number): Promise<IRunRecord[]> {
    return (await this.call<IRunRecord[]>('listRuns', projectId, limit)) ?? [];
  }
  claimRun(
    ref: IRunRef,
    owner: string,
    nowIso: string,
    leaseExpiresAt: string,
  ): Promise<IRunRecord | undefined> {
    return this.call('claimRun', ref, owner, nowIso, leaseExpiresAt);
  }
  requestCancel(ref: IRunRef, nowIso: string): Promise<IRunRecord | undefined> {
    return this.call('requestCancel', ref, nowIso);
  }
  settleRun(
    ref: IRunRef,
    owner: string | undefined,
    settlement: ISettlement,
  ): Promise<IRunRecord | undefined> {
    return this.call('settleRun', ref, owner ?? null, settlement).then(
      (value) => value as IRunRecord | undefined,
    );
  }
  findStuckRuns(nowIso: string, queuedBeforeIso: string, limit: number) {
    return this.call<{ queued: IRunRef[]; expired: IRunRef[] }>(
      'findStuckRuns',
      nowIso,
      queuedBeforeIso,
      limit,
    );
  }
  usageForDay(projectId: string, day: string): Promise<IUsageTotals> {
    return this.call('usageForDay', projectId, day);
  }
}
