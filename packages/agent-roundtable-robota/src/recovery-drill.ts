import { MemoryConversationStore } from '@robota-sdk/agent-roundtable';
import { vi } from 'vitest';
import type {
  ConversationClaim,
  ConversationCommit,
  ConversationStore,
  JsonValue,
  Roundtable,
  RunResult,
} from '@robota-sdk/agent-roundtable';
import type { RecoveryJournal, RecoveryJournalEntry, RecoveryScope } from './recovery-journal';

/**
 * Test harness for recovery. JavaScript cannot kill running code, so a "process generation" is a set
 * of handles whose every I/O hangs forever once the generation is killed; what it already wrote stays
 * on the shared disk, which is all a later generation sees.
 */
export const LEASE_MS = 10_000;

// Every importing test file runs on a clock that stands still, so a claim is never renewed or lost
// because the machine stalled: only `World.generation` moves the store past a lease. `Date` itself
// stays real, because the journal codec refuses a copied date once the global class is replaced.
vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
vi.spyOn(Date, 'now').mockReturnValue(Date.now());

/** Decides, for the n-th journal entry a generation appends, whether the kill lands before or after it is written. */
export type KillGate = (entry: RecoveryJournalEntry, n: number) => 'before' | 'after' | undefined;

/** A kill chosen by position, so every position a reference run produces can be enumerated. */
export type KillPlan =
  /** Kill after the n-th write to the conversation store (0 is its creation); the reply is lost or delivered. */
  | { at: 'commit'; n: number; replyLost: boolean }
  /** Kill at the k-th journal append, which reaches the disk or not. */
  | { at: 'append'; k: number; written: boolean };

const gateOf = (kill: KillGate | KillPlan | undefined): KillGate | undefined => {
  if (typeof kill === 'function' || kill === undefined) return kill;
  if (kill.at !== 'append') return undefined;
  return (_entry, n) => (n === kill.k ? (kill.written ? 'after' : 'before') : undefined);
};

/** The disk and the outside world: everything that outlives a process. */
export class World {
  /**
   * With it, a generation's journals are the ones it returns instead of the in-memory map, so the same
   * kill points can be driven through a real journal. Called once per generation: a new process opens
   * its own handles over whatever the dead one left.
   */
  constructor(readonly journalsOf?: () => (scope: RecoveryScope) => RecoveryJournal) {}

  skew = 0;
  readonly disk = new MemoryConversationStore({ now: () => Date.now() + this.skew });
  readonly journals = new Map<string, RecoveryJournalEntry[]>();
  /** How many times each external effect actually ran. */
  readonly effects = new Map<string, number>();

  private readonly processes: Generation[] = [];

  /** A new process; the previous one's claim is past its lease by the time this one starts. */
  generation(kill?: KillGate | KillPlan, interrupt?: () => void): Generation {
    this.skew += LEASE_MS + 1;
    const process = new Generation(this, kill, interrupt);
    this.processes.push(process);
    return process;
  }

  /** Ends the case: every killed process lets go of what it was hung on, so nothing of it stays alive. */
  teardown(): void {
    for (const process of this.processes) process.teardown();
  }
}

export class Generation {
  killed = false;
  /** Writes to the conversation store and journal appends this generation attempted. */
  writes = 0;
  appends = 0;
  readonly store: ConversationStore;
  private readonly gate: KillGate | undefined;
  private resolveKilled!: () => void;
  readonly whenKilled = new Promise<void>((resolve) => (this.resolveKilled = resolve));

  constructor(
    readonly world: World,
    private readonly plan?: KillGate | KillPlan,
    /**
     * With it, the plan's point stops the process in-process instead of killing it: `interrupt` is
     * called there (a host cancelling, a timeout, a disposal) and everything keeps running.
     */
    private readonly interrupt?: () => void,
  ) {
    this.gate = gateOf(plan);
    const disk = world.disk;
    const gated = <T>(op: () => Promise<T>): Promise<T> => (this.killed ? this.hang() : op());
    const written = async <T>(op: () => Promise<T>): Promise<T> => {
      if (this.killed) return this.hang();
      const n = this.writes++;
      if (n > 400) throw new Error('A generation is writing without end');
      const result = await op();
      const commitPlan = typeof plan === 'object' ? plan : undefined;
      if (commitPlan?.at === 'commit' && commitPlan.n === n) {
        if (this.interrupt) {
          this.interrupt();
          return result;
        }
        this.kill();
        if (commitPlan.replyLost) return this.hang();
      }
      return result;
    };
    this.store = {
      durability: 'durable',
      create: (id, state: JsonValue) => written(() => disk.create(id, state)),
      load: (id) => gated(() => disk.load(id)),
      claim: (id, owner, ms) => gated(() => disk.claim(id, owner, ms)),
      renew: (claim: ConversationClaim, ms) => gated(() => disk.renew(claim, ms)),
      release: (claim: ConversationClaim) => gated(() => disk.release(claim)),
      commit: (change: ConversationCommit) => written(() => disk.commit(change)),
      lookupOperation: (id, operation) => gated(() => disk.lookupOperation(id, operation)),
    };
  }

  private backing: ((scope: RecoveryScope) => RecoveryJournal) | undefined;
  private readonly hung = new Set<(reason: Error) => void>();
  private tornDown = false;

  /** An operation of a killed process, which never finishes until the case is torn down. */
  private hang(): Promise<never> {
    if (this.tornDown) return Promise.reject(new Error('The killed process was torn down'));
    return new Promise<never>((_resolve, reject) => this.hung.add(reject));
  }

  /** Fails every hung operation, so the dead process's own cleanup can run and release its timers. */
  teardown(): void {
    this.tornDown = true;
    for (const reject of this.hung) reject(new Error('The killed process was torn down'));
    this.hung.clear();
  }

  /** Runs an outside-world operation of this process, which a killed process never finishes. */
  io<T>(op: () => Promise<T>): Promise<T> {
    return this.killed ? this.hang() : op();
  }

  kill(): void {
    this.killed = true;
    this.resolveKilled();
  }

  /** The journal of one scope, durable unless the test says otherwise. */
  journal(
    scope: RecoveryScope,
    durability: RecoveryJournal['durability'] = 'durable',
  ): RecoveryJournal {
    const key = `${scope.conversationId}/${scope.participantId}`;
    const backing = (this.backing ??= this.world.journalsOf?.())?.(scope);
    return {
      durability,
      read: async () => {
        if (this.killed) return this.hang();
        if (backing) return structuredClone([...(await backing.read())]);
        return structuredClone(this.world.journals.get(key) ?? []);
      },
      append: async (entry) => {
        if (this.killed) return this.hang();
        const n = this.appends++;
        const when = this.gate?.(entry, n);
        const write = (): Promise<void> | void => {
          if (backing) return backing.append(structuredClone(entry));
          const entries = this.world.journals.get(key) ?? [];
          entries.push(structuredClone(entry));
          this.world.journals.set(key, entries);
        };
        if (this.interrupt) {
          // The entry is written either way; the stop lands just before or just after it.
          if (when === 'before') this.interrupt();
          const pending = write();
          if (pending) await pending;
          if (when === 'after') this.interrupt();
          return;
        }
        if (when === 'before') {
          this.kill();
          return this.hang();
        }
        const pending = write();
        // Only a real journal's write is asynchronous; the in-memory one keeps its timing.
        if (pending) await pending;
        if (when === 'after') {
          this.kill();
          return this.hang();
        }
      },
    };
  }
}

export type Outcome = { killed: true } | { killed: false; result: RunResult };

/** Runs until it finishes or the generation is killed; a killed run never settles, so it is abandoned. */
export async function runUntilKilled(gen: Generation, room: Roundtable): Promise<Outcome> {
  const run = room.run();
  run.catch(() => {});
  return Promise.race([
    run.then((result) => ({ killed: false as const, result })),
    gen.whenKilled.then(() => ({ killed: true as const })),
  ]);
}
