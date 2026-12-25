/** An owner's explicit choice of connector for a case, kept apart from model-written case text. */
import { createSharedLock } from '../base/host/node/shared-lock.js';
import { ConnectorRefusedError } from '../connectors/book.js';

import type { IHeldLock, IStateFiles, TSleep } from '../base/host/host.js';
import type { IConnectorStore } from '../connectors/book.js';
import type { ICase, ICaseStore } from './types.js';
import type { IConnector } from '../connectors/types.js';
import type { ICaseActionScope } from '../connectors/tool-scope.js';

export interface ICaseConnectorBinding {
  readonly revision: string;
  readonly connectorId?: string;
  readonly error?: true;
}

export interface ICaseConnectorAuthority {
  readonly connectorId: string;
  readonly generation: string;
}

export interface ICaseAuthorityState {
  readonly case: ICase;
  readonly binding: ICaseConnectorAuthority;
  readonly connector: IConnector;
}

export interface ICaseConnectorBindings {
  get(caseId: string): Promise<ICaseConnectorBinding | undefined>;
  set(
    caseId: string,
    connectorId: string | null,
    revision: string,
  ): Promise<ICaseConnectorBinding | undefined>;
  fence(caseId: string, revision: string): Promise<ICaseConnectorBinding | undefined>;
  /** Take a snapshot under both locks. It must be rechecked at effect dispatch. */
  authoritySnapshot(caseId: string): Promise<ICaseConnectorAuthority | undefined>;
  /** Synchronously use the current authority while both locks are held; the boxed value is not awaited. */
  withAuthority<T>(
    caseId: string,
    use: (state: ICaseAuthorityState | undefined) => { readonly value: T },
  ): Promise<{ readonly value: T }>;
  /** Clear a case on closure while the caller holds the shared settings lock. */
  closeLocked(caseId: string): Promise<void>;
  /** Revoke references before a connector record is removed; caller holds the shared lock. */
  removeConnectorLocked(connectorId: string): Promise<void>;
}

interface ISavedBinding {
  readonly revision: string;
  readonly generation: string;
  readonly connectorId?: string;
  readonly error?: never;
}

type TBindingState =
  | ISavedBinding
  | {
      readonly revision: string;
      readonly error: true;
      readonly connectorId?: never;
      readonly generation?: never;
    };

const CASE_ID = /^case-[a-z0-9]{1,40}$/u;
export const CONNECTOR_ID = /^connector-[a-z0-9-]{1,60}$/u;
const REVISION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * Built from the case and connector records alone, so both books can be made with it: the connector
 * book takes a removed connector out of every case, and the case book clears a closed case's choice.
 * The case record is the whole of it, every case, where a book lists only the newest.
 */
export function createCaseConnectorBindings(options: {
  readonly files: IStateFiles;
  readonly cases: ICaseStore;
  readonly connectors: Pick<IConnectorStore, 'get'>;
  /** The same filesystem-backed lock that protects connector scope changes and removals. */
  readonly scope: ICaseActionScope;
  /** The lock that protects case writes, including closure in another process. */
  readonly writes: ICaseActionScope;
  /** How a wait for the two locks together passes; real time when absent. */
  readonly sleep?: TSleep;
}): ICaseConnectorBindings {
  const { files } = options;
  const nameOf = (caseId: string): string => {
    if (!CASE_ID.test(caseId)) throw new ConnectorRefusedError('Invalid case id');
    return `${caseId}.json`;
  };
  const write = (caseId: string, value: ISavedBinding, recovering = false): void => {
    const name = nameOf(caseId);
    try {
      // Preserve an unexpected folder during explicit recovery instead of deleting its contents.
      files.write(name, `${JSON.stringify(value)}\n`, { retireFolder: recovering });
    } catch {
      throw new ConnectorRefusedError('The case connector setting could not be saved');
    }
  };
  const recoveryName = (caseId: string): string => `${nameOf(caseId)}.recovery`;
  const clearRecovery = (caseId: string): void => {
    try {
      files.retireFolder(recoveryName(caseId));
      files.remove(recoveryName(caseId));
    } catch {
      throw new ConnectorRefusedError('The case connector recovery setting could not be saved');
    }
  };
  const hasRecovery = (caseId: string): boolean => {
    try {
      return files.inspect(recoveryName(caseId)) !== undefined;
    } catch {
      throw new ConnectorRefusedError('The case connector recovery setting cannot be read');
    }
  };
  const recoveryRevision = (caseId: string): string => {
    const name = recoveryName(caseId);
    try {
      try {
        const token = files.read(name)?.trim();
        if (token !== undefined && REVISION.test(token)) return `broken:${token}`;
      } catch {
        /* Rotating the token also invalidates an unreadable recovery request. */
      }
      const token = crypto.randomUUID();
      files.write(name, `${token}\n`, { retireFolder: true });
      return `broken:${token}`;
    } catch {
      throw new ConnectorRefusedError('The case connector recovery setting cannot be read');
    }
  };
  const read = (caseId: string): ISavedBinding | undefined => {
    try {
      const text = files.read(nameOf(caseId));
      if (text === undefined) return undefined;
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
      const entry = value as { revision?: unknown; generation?: unknown; connectorId?: unknown };
      if (
        typeof entry.revision !== 'string' ||
        !REVISION.test(entry.revision) ||
        (entry.generation !== undefined &&
          (typeof entry.generation !== 'string' || !REVISION.test(entry.generation))) ||
        (entry.connectorId !== undefined &&
          (typeof entry.connectorId !== 'string' || !CONNECTOR_ID.test(entry.connectorId)))
      )
        throw new Error();
      return {
        revision: entry.revision,
        generation: entry.generation ?? entry.revision,
        ...(entry.connectorId !== undefined && { connectorId: entry.connectorId }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new ConnectorRefusedError('The case connector setting cannot be read');
    }
  };
  const present = (caseId: string): TBindingState => {
    let found: ISavedBinding | undefined;
    try {
      found = read(caseId);
    } catch (error) {
      if (!(error instanceof ConnectorRefusedError)) throw error;
      return { revision: recoveryRevision(caseId), error: true };
    }
    if (found !== undefined && !hasRecovery(caseId)) return found;
    const refreshed: ISavedBinding = {
      ...found,
      revision: crypto.randomUUID(),
      generation: crypto.randomUUID(),
    };
    write(caseId, refreshed);
    clearRecovery(caseId);
    return refreshed;
  };
  const visible = (state: TBindingState): ICaseConnectorBinding => ({
    revision: state.revision,
    ...(state.connectorId !== undefined && { connectorId: state.connectorId }),
    ...(state.error === true && { error: true }),
  });
  const prune = async (): Promise<void> => {
    const retained = new Set((await options.cases.list()).map((item) => `${item.id}.json`));
    for (const name of files.list()) {
      const match =
        /^(case-[a-z0-9]{1,40}\.json)(?:\.recovery)?(?:(?:\.[0-9]+)?\.[0-9a-f-]+\.tmp)?$/u.exec(
          name,
        );
      if (match !== null && (!retained.has(match[1]!) || name.endsWith('.tmp'))) {
        try {
          files.retireFolder(name);
          files.remove(name);
        } catch {
          // allow-fallback: an inaccessible orphan must not prevent a different case from being used.
        }
      }
    }
  };
  /** Both locks or neither, so that a wait for one never holds up whoever needs only the other. */
  const holdBoth = createSharedLock(
    () => {
      const scope = options.scope.tryHold();
      if (scope === undefined) return undefined;
      let writes: IHeldLock | undefined;
      try {
        writes = options.writes.tryHold();
      } finally {
        if (writes === undefined) scope.release();
      }
      if (writes === undefined) return undefined;
      const held = writes;
      return {
        release: () => {
          try {
            held.release();
          } finally {
            scope.release();
          }
        },
      };
    },
    {
      busy: 'Case authority is busy; try again',
      unavailable: 'Case authority cannot be locked',
      refuse: (reason) => new ConnectorRefusedError(reason),
      attempts: 100,
      sleep: options.sleep,
    },
  );
  const withAuthority = <T>(
    caseId: string,
    use: (state: ICaseAuthorityState | undefined) => { readonly value: T },
  ): Promise<{ readonly value: T }> =>
    holdBoth(async () => {
      let state: ICaseAuthorityState | undefined;
      const found = await options.cases.get(caseId);
      if (found?.state === 'open' && !hasRecovery(caseId)) {
        const current = read(caseId);
        if (current?.connectorId !== undefined) {
          const connector = await options.connectors.get(current.connectorId);
          if (connector !== undefined) {
            state = {
              case: found,
              binding: { connectorId: current.connectorId, generation: current.generation },
              connector,
            };
          }
        }
      }
      // Never await the caller's value while either lock is held.
      return { value: use(state).value };
    });
  return {
    withAuthority,
    authoritySnapshot: async (caseId) =>
      (await withAuthority(caseId, (state) => ({ value: state?.binding }))).value,
    get: (caseId) =>
      options.scope.exclusive(async () => {
        const found = await options.cases.get(caseId);
        if (found === undefined) return undefined;
        await prune();
        const current = present(caseId);
        return found.state === 'closed' && current.connectorId !== undefined
          ? { revision: current.revision }
          : visible(current);
      }),
    set: (caseId, connectorId, revision) =>
      options.scope.exclusive(async () => {
        const found = await options.cases.get(caseId);
        if (found === undefined) return undefined;
        const current = present(caseId);
        if (current.revision !== revision || (current.error === true && connectorId !== null)) {
          throw new ConnectorRefusedError('Case connector settings changed; try again');
        }
        if (connectorId !== null) {
          if (
            !CONNECTOR_ID.test(connectorId) ||
            (await options.connectors.get(connectorId)) === undefined
          ) {
            throw new ConnectorRefusedError('Choose a connector that exists');
          }
          if (found.state !== 'open') throw new ConnectorRefusedError('This case is closed');
        }
        const next: ISavedBinding = {
          revision: crypto.randomUUID(),
          generation: crypto.randomUUID(),
          ...(connectorId !== null && { connectorId }),
        };
        await prune();
        write(caseId, next, current.error === true);
        clearRecovery(caseId);
        if (connectorId !== null && (await options.cases.get(caseId))?.state !== 'open') {
          write(caseId, { revision: crypto.randomUUID(), generation: crypto.randomUUID() });
          throw new ConnectorRefusedError('This case is closed');
        }
        return visible(next);
      }),
    fence: (caseId, revision) =>
      options.scope.exclusive(async () => {
        const found = await options.cases.get(caseId);
        if (found === undefined) return undefined;
        await prune();
        const current = present(caseId);
        if (current.revision !== revision) {
          return found.state === 'closed' && current.connectorId !== undefined
            ? { revision: current.revision }
            : visible(current);
        }
        const next =
          current.error === true || found.state === 'closed'
            ? { revision: crypto.randomUUID(), generation: crypto.randomUUID() }
            : { ...current, revision: crypto.randomUUID() };
        write(caseId, next, current.error === true);
        clearRecovery(caseId);
        return visible(next);
      }),
    closeLocked: async (caseId) => {
      if (!files.exists(nameOf(caseId)) && !files.exists(recoveryName(caseId))) return;
      write(caseId, { revision: crypto.randomUUID(), generation: crypto.randomUUID() }, true);
      clearRecovery(caseId);
    },
    removeConnectorLocked: async (connectorId) => {
      const retained = new Set((await options.cases.list()).map((item) => item.id));
      for (const name of files.list()) {
        const match = /^(case-[a-z0-9]{1,40})\.json$/u.exec(name);
        if (match === null) continue;
        const caseId = match[1]!;
        if (!retained.has(caseId)) continue;
        let clear = hasRecovery(caseId);
        try {
          clear ||= read(caseId)?.connectorId === connectorId;
        } catch (error) {
          if (!(error instanceof ConnectorRefusedError)) throw error;
          clear = true;
        }
        if (clear) {
          write(caseId, { revision: crypto.randomUUID(), generation: crypto.randomUUID() }, true);
          clearRecovery(caseId);
        }
      }
    },
  };
}
