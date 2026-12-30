import type { ConversationStore } from '../store-types';
import type { Roundtable, RunResult } from '../types';

/**
 * One simulated process over storage shared across test restarts. A kill blocks all subsequent
 * I/O. The wrapper advertises durability only inside the simulation so even a memory-backed
 * fixture can exercise recovery. It gives no production durability guarantee.
 */
export class SimulatedStoreProcess {
  killed = false;
  writes = 0;
  readonly store: ConversationStore;
  private resolveKilled!: () => void;
  readonly whenKilled = new Promise<void>((resolve) => (this.resolveKilled = resolve));

  constructor(
    disk: ConversationStore,
    /** Zero-based write index, counting creation and commits. */
    stop?: { n: number; replyLost: boolean },
    /** Simulate an in-process interruption in place of process death. */
    interrupt?: () => void,
  ) {
    const written = async <T>(op: () => Promise<T>): Promise<T> => {
      if (this.killed) return this.hang();
      const n = this.writes++;
      if (n > 400) throw new Error('A generation is writing without end');
      const result = await op();
      if (stop?.n === n) {
        if (interrupt) interrupt();
        else {
          this.kill();
          if (stop.replyLost) return this.hang();
        }
      }
      return result;
    };
    this.store = {
      durability: 'durable',
      create: (id, state) => written(() => disk.create(id, state)),
      commit: (change) => written(() => disk.commit(change)),
      load: (id) => this.io(() => disk.load(id)),
      claim: (id, owner, ms) => this.io(() => disk.claim(id, owner, ms)),
      renew: (claim, ms) => this.io(() => disk.renew(claim, ms)),
      release: (claim) => this.io(() => disk.release(claim)),
      lookupOperation: (id, operation) => this.io(() => disk.lookupOperation(id, operation)),
    };
  }

  private readonly hung = new Set<(reason: Error) => void>();
  private tornDown = false;

  /** An operation of a killed process, which never finishes until the case is torn down. */
  protected hang(): Promise<never> {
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
}

/** A killed process may never settle. Observe both promises even after one wins the race. */
export async function runUntilKilled(
  process: SimulatedStoreProcess,
  room: Roundtable,
): Promise<{ killed: true } | { killed: false; result: RunResult }> {
  return Promise.race([
    room.run().then((result) => ({ killed: false as const, result })),
    process.whenKilled.then(() => ({ killed: true as const })),
  ]);
}
