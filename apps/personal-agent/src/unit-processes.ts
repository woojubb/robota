/**
 * Clearing the unit's process table before it stops.
 *
 * What the agent spawns runs as its own user: the browser, the pages it renders and anything those
 * detached. A process that survives the final checkpoint could still write the account's state, so
 * before the unit stops itself it kills every other process of its user (never itself or the
 * processes it descends from), looks again and repeats, and refuses to stop when some survive.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface IProcessInfo {
  readonly uids: readonly number[];
  /** The kernel's one-letter state; a zombie or a dead process can write nothing. */
  readonly state: string;
  readonly parent: number;
}

export interface IProcessTable {
  list(): readonly number[];
  /** What the table says about a process, or `undefined` once it is gone. */
  read(pid: number): IProcessInfo | undefined;
}

/** The table `/proc` shows: one directory per process, with a `status` file. */
export function procfsProcessTable(root = '/proc'): IProcessTable {
  return {
    list: () =>
      readdirSync(root)
        .filter((name) => /^[1-9][0-9]*$/u.test(name))
        .map(Number),
    read(pid) {
      let status: string;
      try {
        status = readFileSync(join(root, String(pid), 'status'), 'utf8');
      } catch {
        // allow-fallback: a process that exited between listing and reading is simply gone.
        return undefined;
      }
      const field = (name: string): string | undefined =>
        new RegExp(`^${name}:\\s*(.*)$`, 'mu').exec(status)?.[1]?.trim();
      const uids = (field('Uid') ?? '').split(/\s+/u).filter((word) => /^\d+$/u.test(word));
      const parent = Number(field('PPid'));
      const state = field('State')?.charAt(0);
      if (uids.length === 0 || state === undefined || !Number.isInteger(parent)) return undefined;
      return { uids: uids.map(Number), state, parent };
    },
  };
}

export type TClearOutcome =
  | { readonly status: 'cleared'; readonly killed: number }
  | { readonly status: 'survivors'; readonly pids: readonly number[] }
  | { readonly status: 'unsafe'; readonly reason: string };

export interface IClearProcessesOptions {
  readonly table: IProcessTable;
  /** The user whose processes are cleared. */
  readonly uid: number | undefined;
  /** The agent itself: neither it nor its ancestors are ever signalled. */
  readonly self: number;
  readonly kill: (pid: number) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Rounds of kill and look, and the time all of them together may take. */
  readonly maxRounds?: number;
  readonly deadlineMs?: number;
  /** What a round waits before looking again. */
  readonly settleMs?: number;
}

const GONE = new Set(['Z', 'X', 'x']);

export async function clearOtherProcesses(options: IClearProcessesOptions): Promise<TClearOutcome> {
  const { table, uid, self } = options;
  if (uid === undefined || uid === 0) {
    return { status: 'unsafe', reason: 'The unit does not run as an ordinary user' };
  }
  const maxRounds = options.maxRounds ?? 8;
  const deadlineMs = options.deadlineMs ?? 10_000;
  const settleMs = options.settleMs ?? 100;

  const ancestors = (): Set<number> => {
    const chain = new Set<number>([self]);
    for (let pid = table.read(self)?.parent; pid !== undefined && pid > 0;) {
      if (chain.has(pid)) break;
      chain.add(pid);
      pid = table.read(pid)?.parent;
    }
    return chain;
  };
  /** Every live process of the user other than the agent and its ancestors. */
  const others = (): number[] => {
    const keep = ancestors();
    return table
      .list()
      .filter((pid) => pid > 1 && !keep.has(pid))
      .filter((pid) => {
        const info = table.read(pid);
        return info !== undefined && !GONE.has(info.state) && info.uids.some((one) => one === uid);
      });
  };

  const started = options.now();
  let killed = 0;
  for (let round = 0; round < maxRounds && options.now() - started <= deadlineMs; round += 1) {
    const targets = others();
    if (targets.length === 0) return { status: 'cleared', killed };
    for (const pid of targets) {
      try {
        options.kill(pid);
        killed += 1;
      } catch {
        // allow-fallback: one already gone needs no signal, and one that cannot be signalled is found again by the next look.
      }
    }
    await options.sleep(settleMs);
  }
  const left = others();
  return left.length === 0 ? { status: 'cleared', killed } : { status: 'survivors', pids: left };
}

/** The default way to signal a process: SIGKILL, which cannot be caught or deferred. */
export function killProcess(pid: number): void {
  process.kill(pid, 'SIGKILL');
}
