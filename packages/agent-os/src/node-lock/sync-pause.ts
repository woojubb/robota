const CELL = new Int32Array(new SharedArrayBuffer(4));

/** Waits synchronously: the lock operations are synchronous, as the stores that call them are. */
export function pauseSync(ms: number): void {
  Atomics.wait(CELL, 0, 0, ms);
}
