/** Owner-selected connector tools a case may propose, kept separately from service content. */
import { ConnectorRefusedError } from './book.js';

import type { IHeldLock, IStateFiles } from '../base/host/host.js';

export interface ICaseActionSnapshot {
  readonly revision: string;
  /** Changes when authority changes, not when an unchanged setting is fenced. */
  readonly generation: string;
  readonly tools: readonly string[];
}

export interface ICaseActionScope {
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** Try once without waiting, so a caller can acquire multiple locks without holding one while waiting. */
  tryExclusive<T>(
    work: () => Promise<T>,
  ): Promise<{ readonly acquired: false } | { readonly acquired: true; readonly value: T }>;
  /** Serialize a connection check and its completion for one connector without blocking others. */
  exclusiveConnector<T>(connectorId: string, work: () => Promise<T>): Promise<T>;
  /** Hold `exclusive` while using this result to authorize an action. */
  tools(connectorId: string): Promise<readonly string[]>;
  /** Read the allowed tools and their shared revision as one snapshot. */
  snapshot(connectorId: string): ICaseActionSnapshot;
  /** The previously displayed owner choices while an allow is still being confirmed. */
  pendingSnapshot(connectorId: string): ICaseActionSnapshot | undefined;
  /** Issue a stable recovery revision while this connector's scope is unreadable. Caller holds the lock. */
  errorRevision(connectorId: string): string;
  /** Mark a disconnect immediately and hold the mark until the attempt ends. */
  beginDisconnect(connectorId: string): { complete(): void; release(): void };
  /** Serialize the final synchronous dispatch with the start of a connection change. */
  withDispatch<T>(connectorId: string, work: () => T): T;
  /** Fence interrupted or completed disconnects before reopening settings. Caller holds the lock. */
  settleDisconnects(connectorId: string, disconnected?: boolean): Promise<void>;
  transitioning(connectorId: string): boolean;
  /** Fence a revision without changing a newer setting. Caller holds the lock. */
  fence(connectorId: string, expected?: string): Promise<void>;
  /** Establish an empty scope only when none exists; caller holds the settings lock. */
  initialize(connectorId: string): Promise<void>;
  /** Captured synchronously before a request yields to another settings change. */
  version(connectorId: string, tool: string): string;
  /** Stage an allow without exposing it; caller holds the settings lock. */
  stageAllow(connectorId: string, tool: string, expected: string): string;
  /** Commit a staged allow only after connection verification; caller holds the settings lock. */
  finishAllow(connectorId: string, revision: string, connected: boolean): void;
  set(
    connectorId: string,
    tool: string,
    allowed: boolean,
    expected?: string,
  ): Promise<string | undefined>;
  reset(connectorId: string, expected?: string): Promise<void>;
  clear(connectorId: string): Promise<void>;
}

type IScopeState = ICaseActionSnapshot;

interface IPendingAllow {
  readonly previous: IScopeState;
  readonly next: string;
  readonly recovery: string;
}

const CONNECTOR_ID = /^connector-[a-z0-9-]{1,60}$/u;
const VERSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MAX_TOOL_NAME = 128;
const MAX_TOOLS = 200;
const PENDING = 'pending-allow.json';
const SCOPE = 'scope.json';

/** The refusal a settings lock raises: the connector flows that call it catch exactly this error. */
const refuse = (reason: string): ConnectorRefusedError => new ConnectorRefusedError(reason);

/** A missing scope grants nothing; an unreadable or malformed scope is never replaced by a guess. */
export function createCaseActionScope(files: IStateFiles): ICaseActionScope {
  // Keep the lock beside scope data so an unreadable scope cannot stop the owner blocking a tool.
  const beside = files.neighbours();
  const lockName = `${beside.name}-connector-settings`;
  const recovery = beside.files.folder(`.${beside.name}-recovery`, { lazy: true });
  const transitions = beside.files.folder(`.${beside.name}-transitions`, { lazy: true });
  const fallback = files.folder('.connection-transitions', { lazy: true });
  /**
   * What a connection change shows of itself in a folder. While it goes on it is a lock its agent holds
   * (`active`), named after the connector and the change; when it is over, a file of that name says how it
   * ended (`done` or `interrupted`).
   */
  interface IMarker {
    readonly folder: IStateFiles;
    readonly name: string;
    readonly state: 'active' | 'done' | 'interrupted';
  }
  const settingsLock = (name: string, attempts: number) =>
    beside.files.lockWith(name, {
      busy: 'Connector settings are busy or require recovery. If they remain unavailable, stop every agent using this state folder and follow the case-request recovery instructions in the Personal Agent guide.',
      unavailable: 'Connector settings cannot be locked',
      refuse,
      attempts,
    });
  const exclusive = settingsLock(lockName, 100);
  const checked = (connectorId: string): string => {
    if (!CONNECTOR_ID.test(connectorId)) throw new ConnectorRefusedError('Invalid connector id');
    return connectorId;
  };
  const folderOf = (connectorId: string): IStateFiles =>
    files.folder(checked(connectorId), { lazy: true });
  const validTool = (tool: unknown): tool is string =>
    typeof tool === 'string' && tool.length > 0 && tool.length <= MAX_TOOL_NAME;
  const hasPending = (connectorId: string): boolean => {
    try {
      return folderOf(connectorId).inspect(PENDING, { follow: true }) !== undefined;
    } catch {
      throw new ConnectorRefusedError('The pending case action setting cannot be read');
    }
  };
  const clearRecovery = (connectorId: string): void => {
    try {
      recovery.remove(checked(connectorId));
    } catch {
      throw new ConnectorRefusedError('The case action recovery setting could not be saved');
    }
  };
  const hasRecovery = (connectorId: string): boolean => {
    try {
      return recovery.inspect(checked(connectorId), { follow: true }) !== undefined;
    } catch {
      throw new ConnectorRefusedError('The case action recovery setting cannot be read');
    }
  };
  const read = (connectorId: string): IScopeState => {
    const folder = folderOf(connectorId);
    try {
      if (files.inspect(undefined, { follow: true })?.kind !== 'folder')
        throw new Error('not a directory');
      const facts = folder.inspect(undefined, { follow: true });
      if (facts === undefined) return { revision: '0', generation: '0', tools: [] };
      if (facts.kind !== 'folder') throw new Error('not a directory');
      // An existing directory without its state file is damaged, not a fresh empty scope.
      const text = folder.read(SCOPE);
      if (text === undefined) throw new Error('missing scope');
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null || Array.isArray(value))
        throw new Error('invalid scope');
      const { revision, generation, tools } = value as {
        revision?: unknown;
        generation?: unknown;
        tools?: unknown;
      };
      if (
        typeof revision !== 'string' ||
        !VERSION.test(revision) ||
        (generation !== undefined &&
          (typeof generation !== 'string' || !VERSION.test(generation))) ||
        !Array.isArray(tools) ||
        tools.length > MAX_TOOLS ||
        !tools.every(validTool) ||
        new Set(tools).size !== tools.length
      ) {
        throw new Error('invalid scope');
      }
      return { revision, generation: generation ?? revision, tools: tools as string[] };
    } catch {
      throw new ConnectorRefusedError('The case action settings cannot be read');
    }
  };
  const write = (connectorId: string, next: IScopeState): void => {
    const folder = folderOf(connectorId);
    try {
      folder.write(SCOPE, `${JSON.stringify(next)}\n`);
      files.flush();
      beside.files.flush();
    } catch {
      throw new ConnectorRefusedError('The case action settings could not be saved');
    }
  };
  const transitionMarkers = (connectorId: string): IMarker[] => {
    checked(connectorId);
    const markersIn = (folder: IStateFiles): IMarker[] => {
      const mine = (name: string): boolean => name.startsWith(`${connectorId}.`);
      const ended = folder
        .list()
        .filter(mine)
        .flatMap((name): IMarker[] =>
          name.endsWith('.done')
            ? [{ folder, name, state: 'done' }]
            : name.endsWith('.interrupted')
              ? [{ folder, name, state: 'interrupted' }]
              : [],
        );
      const active = folder
        .locks()
        .filter(mine)
        .map((name): IMarker => ({ folder, name, state: 'active' }));
      return [...ended, ...active];
    };
    try {
      // If a disconnect marker could not be created, authority cannot be confirmed.
      beside.files.checkWritable();
      let primary: IMarker[] = [];
      try {
        transitions.checkWritable();
        primary = markersIn(transitions);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      return [...primary, ...markersIn(fallback)];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new ConnectorRefusedError('Connector transition settings cannot be read');
    }
  };
  const transitioning = (connectorId: string): boolean => transitionMarkers(connectorId).length > 0;
  const authorized = (connectorId: string, duringDisconnect = false): IScopeState => {
    if (!duringDisconnect && transitioning(connectorId)) {
      throw new ConnectorRefusedError('The connector is disconnecting');
    }
    if (hasRecovery(connectorId)) {
      throw new ConnectorRefusedError('The case action settings require recovery');
    }
    if (hasPending(connectorId)) {
      throw new ConnectorRefusedError('The case action settings require recovery');
    }
    const current = read(connectorId);
    if (hasRecovery(connectorId)) {
      throw new ConnectorRefusedError('The case action settings require recovery');
    }
    if (hasPending(connectorId)) {
      throw new ConnectorRefusedError('The case action settings require recovery');
    }
    if (!duringDisconnect && transitioning(connectorId)) {
      throw new ConnectorRefusedError('The connector is disconnecting');
    }
    return current;
  };
  const readPending = (connectorId: string): IPendingAllow => {
    try {
      const text = folderOf(connectorId).read(PENDING);
      if (text === undefined) throw new Error();
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
      const entry = value as { previous?: unknown; next?: unknown; recovery?: unknown };
      if (
        typeof entry.previous !== 'object' ||
        entry.previous === null ||
        Array.isArray(entry.previous)
      )
        throw new Error();
      const previous = entry.previous as {
        revision?: unknown;
        generation?: unknown;
        tools?: unknown;
      };
      if (
        typeof previous.revision !== 'string' ||
        !VERSION.test(previous.revision) ||
        (previous.generation !== undefined &&
          (typeof previous.generation !== 'string' || !VERSION.test(previous.generation))) ||
        !Array.isArray(previous.tools) ||
        !previous.tools.every(validTool) ||
        previous.tools.length > MAX_TOOLS ||
        new Set(previous.tools).size !== previous.tools.length ||
        typeof entry.next !== 'string' ||
        !VERSION.test(entry.next) ||
        typeof entry.recovery !== 'string' ||
        !VERSION.test(entry.recovery)
      )
        throw new Error();
      return {
        previous: {
          revision: previous.revision,
          generation: previous.generation ?? previous.revision,
          tools: previous.tools as string[],
        },
        next: entry.next,
        recovery: entry.recovery,
      };
    } catch {
      throw new ConnectorRefusedError('The pending case action setting cannot be read');
    }
  };
  const writePending = (connectorId: string, pending: IPendingAllow): void => {
    try {
      folderOf(connectorId).write(PENDING, `${JSON.stringify(pending)}\n`);
    } catch {
      throw new ConnectorRefusedError('The pending case action setting could not be saved');
    }
  };
  const recoverPending = (connectorId: string): void => {
    if (!hasPending(connectorId)) return;
    try {
      const pending = readPending(connectorId);
      const current = read(connectorId);
      if (![pending.previous.revision, pending.next, pending.recovery].includes(current.revision)) {
        throw new ConnectorRefusedError('The pending case action setting cannot be recovered');
      }
      write(connectorId, { ...pending.previous, revision: pending.recovery });
      folderOf(connectorId).remove(PENDING);
    } catch (error) {
      if (error instanceof ConnectorRefusedError) throw error;
      throw new ConnectorRefusedError('The pending case action setting could not be recovered');
    }
  };
  const isBroken = (connectorId: string): boolean => {
    try {
      const current = read(connectorId);
      if (hasPending(connectorId)) {
        const pending = readPending(connectorId);
        if (![pending.previous.revision, pending.next, pending.recovery].includes(current.revision))
          throw new ConnectorRefusedError('The pending case action setting cannot be recovered');
      }
      return false;
    } catch (error) {
      if (!(error instanceof ConnectorRefusedError)) throw error;
      return true;
    }
  };
  const errorRevision = (connectorId: string): string => {
    if (!isBroken(connectorId)) {
      throw new ConnectorRefusedError('Case action settings changed; try again');
    }
    try {
      recovery.ensure();
      const name = checked(connectorId);
      try {
        const token = recovery.read(name)?.trim();
        if (token !== undefined && VERSION.test(token)) return `broken:${token}`;
      } catch {
        /* A fresh token also invalidates any recovery that could not be read. */
      }
      const token = crypto.randomUUID();
      recovery.write(name, `${token}\n`);
      return `broken:${token}`;
    } catch {
      throw new ConnectorRefusedError('The case action recovery setting cannot be read');
    }
  };
  const withDispatch = <T>(connectorId: string, work: () => T): T => {
    checked(connectorId);
    const gate = beside.files.tryLock(`${beside.name}-${connectorId}.dispatch`, refuse);
    if (gate === undefined)
      throw new ConnectorRefusedError('The connector is starting an action; try again');
    try {
      return work();
    } finally {
      gate.release();
    }
  };
  const beginDisconnect = (connectorId: string): { complete(): void; release(): void } =>
    withDispatch(connectorId, () => {
      const name = `${connectorId}.${crypto.randomUUID()}`;
      /** The change's mark in that folder, on the disk before anything is changed. */
      const markIn = (folder: IStateFiles): IHeldLock => {
        folder.ensure();
        const held = folder.tryLock(name, refuse);
        if (held === undefined) throw new Error('marker already exists');
        try {
          folder.flushLocks();
        } catch (error) {
          held.release();
          throw error;
        }
        return held;
      };
      let folder = transitions;
      let held: IHeldLock;
      try {
        held = markIn(transitions);
      } catch {
        folder = fallback;
        try {
          held = markIn(fallback);
        } catch {
          throw new ConnectorRefusedError(
            'The connection change did not start. Restore access to the state folder and retry on this agent. If it remains blocked, stop every agent and follow the case-request recovery instructions.',
          );
        }
      }
      let completed = false;
      return {
        complete: () => {
          try {
            folder.create(`${name}.done`, '');
          } catch (error) {
            // The file may have been made and only the flush after it failed: the change is done then,
            // and its mark is let go here, because a caller this throws at may never let go itself.
            if (folder.exists(`${name}.done`)) {
              completed = true;
              held.release();
            }
            throw error;
          }
          completed = true;
        },
        // A change that cannot say how it ended keeps its mark, which closes the settings as long as this
        // agent runs and reads as interrupted once it has ended.
        release: () => {
          if (!completed) folder.create(`${name}.interrupted`, '');
          held.release();
        },
      };
    });
  const settleDisconnects = async (connectorId: string, disconnected = false): Promise<void> => {
    recoverPending(connectorId);
    const markers = transitionMarkers(connectorId);
    if (markers.length === 0 && !disconnected) return;
    try {
      // The file a change left says how it ended, also when its agent ended before letting go of its mark.
      const ended = new Set(
        markers
          .filter((marker) => marker.state !== 'active')
          .map((marker) => marker.name.slice(0, marker.name.lastIndexOf('.'))),
      );
      const left = markers.filter(
        (marker) => marker.state === 'active' && marker.folder.lockWasLeft(marker.name),
      );
      for (const marker of markers) {
        if (marker.state === 'done' || (marker.state === 'active' && ended.has(marker.name)))
          continue;
        // A mark whose agent ended without a word is a change that was interrupted.
        if (disconnected && (marker.state === 'interrupted' || left.includes(marker))) continue;
        throw new ConnectorRefusedError(
          'The connector change is still in progress or was interrupted',
        );
      }
      const current = read(connectorId);
      if (current.revision !== '0')
        write(connectorId, {
          ...current,
          revision: crypto.randomUUID(),
          generation: crypto.randomUUID(),
          ...(disconnected && { tools: [] }),
        });
      // A mark that is still held is let go by its own agent, which has said how the change ended.
      for (const marker of left) marker.folder.removeLock(marker.name, refuse);
      for (const marker of markers)
        if (marker.state !== 'active') marker.folder.remove(marker.name);
    } catch (error) {
      if (error instanceof ConnectorRefusedError) throw error;
      throw new ConnectorRefusedError('The connector transition could not be settled');
    }
  };
  const reset = async (connectorId: string, expected?: string): Promise<void> => {
    if (expected?.startsWith('broken:') === true) {
      if (errorRevision(connectorId) !== expected) {
        throw new ConnectorRefusedError('Case action settings changed; try again');
      }
    } else if (expected !== undefined && authorized(connectorId).revision !== expected) {
      throw new ConnectorRefusedError('Case action settings changed; try again');
    }
    write(connectorId, {
      revision: crypto.randomUUID(),
      generation: crypto.randomUUID(),
      tools: [],
    });
    // Keep authority closed by the marker until the replacement is durable.
    clearRecovery(connectorId);
    const folder = folderOf(connectorId);
    try {
      for (const name of folder.list()) {
        if (name !== SCOPE) folder.removeTree(name);
      }
    } catch {
      throw new ConnectorRefusedError('The case action settings could not be reset');
    }
  };
  const stageAllow = (connectorId: string, tool: string, expected: string): string => {
    if (!validTool(tool)) throw new ConnectorRefusedError('Invalid tool name');
    const current = authorized(connectorId);
    if (current.revision === '0' || current.revision !== expected) {
      throw new ConnectorRefusedError('Case action settings changed; try again');
    }
    const tools = new Set(current.tools);
    tools.add(tool);
    if (tools.size > MAX_TOOLS) throw new ConnectorRefusedError('Too many case action tools');
    const next = {
      revision: crypto.randomUUID(),
      generation: crypto.randomUUID(),
      tools: [...tools].sort(),
    };
    writePending(connectorId, {
      previous: current,
      next: next.revision,
      recovery: crypto.randomUUID(),
    });
    write(connectorId, next);
    return next.revision;
  };
  const finishAllow = (connectorId: string, revision: string, connected: boolean): void => {
    if (!hasPending(connectorId))
      throw new ConnectorRefusedError('Case action settings changed; try again');
    const pending = readPending(connectorId);
    if (pending.next !== revision || read(connectorId).revision !== revision) {
      throw new ConnectorRefusedError('Case action settings changed; try again');
    }
    if (!connected || transitioning(connectorId)) {
      recoverPending(connectorId);
      throw new ConnectorRefusedError('Choose a connected writable tool for case requests');
    }
    try {
      folderOf(connectorId).remove(PENDING);
    } catch {
      throw new ConnectorRefusedError('The case action setting could not be completed');
    }
  };
  return {
    exclusive,
    tryExclusive: async (work) => {
      const held = beside.files.tryLock(lockName, refuse);
      if (held === undefined) return { acquired: false };
      try {
        return { acquired: true, value: await work() };
      } finally {
        held.release();
      }
    },
    exclusiveConnector: (connectorId, work) => {
      checked(connectorId);
      return settingsLock(`${beside.name}-${connectorId}`, 300)(work);
    },
    tools: async (connectorId) => authorized(connectorId).tools,
    snapshot: (connectorId) => authorized(connectorId),
    pendingSnapshot: (connectorId) => {
      if (!hasPending(connectorId)) return undefined;
      const pending = readPending(connectorId);
      const current = read(connectorId);
      if (![pending.previous.revision, pending.next, pending.recovery].includes(current.revision)) {
        throw new ConnectorRefusedError('The pending case action setting cannot be read');
      }
      return pending.previous;
    },
    errorRevision,
    beginDisconnect,
    withDispatch,
    settleDisconnects,
    transitioning,
    stageAllow,
    finishAllow,
    fence: async (connectorId, expected) => {
      if (expected?.startsWith('broken:') === true) {
        if (isBroken(connectorId) && errorRevision(connectorId) === expected) {
          await reset(connectorId, expected);
        }
        return;
      }
      if (hasPending(connectorId)) {
        const pending = readPending(connectorId);
        if (expected !== undefined && expected !== pending.previous.revision) return;
        recoverPending(connectorId);
        if (expected !== undefined) return;
      }
      const current = read(connectorId);
      if (hasRecovery(connectorId)) {
        write(connectorId, {
          ...current,
          revision: crypto.randomUUID(),
          generation: crypto.randomUUID(),
        });
        clearRecovery(connectorId);
        return;
      }
      if (current.revision === '0' || (expected !== undefined && expected !== current.revision))
        return;
      clearRecovery(connectorId);
      write(connectorId, { ...current, revision: crypto.randomUUID() });
    },
    initialize: async (connectorId) => {
      if (hasPending(connectorId))
        throw new ConnectorRefusedError('The case action change is still in progress');
      await settleDisconnects(connectorId);
      const current = read(connectorId);
      if (current.revision === '0') {
        write(connectorId, {
          revision: crypto.randomUUID(),
          generation: crypto.randomUUID(),
          tools: [],
        });
        clearRecovery(connectorId);
      } else if (hasRecovery(connectorId)) {
        write(connectorId, {
          ...current,
          revision: crypto.randomUUID(),
          generation: crypto.randomUUID(),
        });
        clearRecovery(connectorId);
      }
    },
    version: (connectorId, tool) => {
      if (!validTool(tool)) throw new ConnectorRefusedError('Invalid tool name');
      const current = authorized(connectorId);
      if (current.revision === '0') {
        throw new ConnectorRefusedError('Open the connector settings before allowing case actions');
      }
      return current.revision;
    },
    set: async (connectorId, tool, allowed, expected) => {
      if (!validTool(tool)) throw new ConnectorRefusedError('Invalid tool name');
      let expectedRevision = expected;
      if (!allowed && hasPending(connectorId)) {
        const pending = readPending(connectorId);
        if (expectedRevision !== undefined && expectedRevision !== pending.previous.revision) {
          throw new ConnectorRefusedError('Case action settings changed; try again');
        }
        recoverPending(connectorId);
        if (expectedRevision !== undefined) expectedRevision = pending.recovery;
      }
      const current = authorized(connectorId, !allowed);
      if (allowed && current.revision === '0') {
        throw new ConnectorRefusedError('Open the connector settings before allowing case actions');
      }
      if (expectedRevision !== undefined && expectedRevision !== current.revision) {
        throw new ConnectorRefusedError('Case action settings changed; try again');
      }
      if (allowed) {
        const staged = stageAllow(connectorId, tool, expectedRevision ?? current.revision);
        finishAllow(connectorId, staged, true);
        return staged;
      }
      const tools = new Set(current.tools);
      tools.delete(tool);
      if (tools.size > MAX_TOOLS) throw new ConnectorRefusedError('Too many case action tools');
      // A revoke advances the revision even when the tool is absent, cancelling older allows.
      const next = {
        revision: crypto.randomUUID(),
        generation: crypto.randomUUID(),
        tools: [...tools].sort(),
      };
      write(connectorId, next);
      return undefined;
    },
    reset,
    clear: async (connectorId) => {
      try {
        if (files.inspect(undefined, { follow: true })?.kind !== 'folder')
          throw new Error('not a directory');
        files.removeTree(checked(connectorId));
        clearRecovery(connectorId);
      } catch {
        throw new ConnectorRefusedError('The case action settings could not be cleared');
      }
    },
  };
}
