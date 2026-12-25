/**
 * The resources one CLI run builds, closed by one call. Each resource registers its disposer where
 * it is built, so no exit path needs its own list of what to close and a path cannot forget one.
 */

import { forTerminal } from '../terminal-error.js';

export type TRunDisposer = () => void | Promise<void>;

export interface IRunScope {
  /** Registers what closes `label`'s resource. Call it where the resource is built. */
  add(label: string, disposer: TRunDisposer): void;
  /**
   * Runs every disposer once, the last registered first (a resource built from another closes
   * before it). A failing disposer is reported and the rest still run, so a failed close never hides
   * how the run itself ended. Repeated and concurrent calls share the first close.
   */
  close(): Promise<void>;
}

export function createRunScope(
  report: (message: string) => void = (message) =>
    void process.stderr.write(`${forTerminal(message)}\n`),
): IRunScope {
  const disposers: Array<{ label: string; run: TRunDisposer }> = [];
  let closing: Promise<void> | undefined;
  const runAll = async (): Promise<void> => {
    for (const { label, run } of disposers.reverse()) {
      try {
        await run();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        report(`${label} did not close cleanly: ${reason}`);
      }
    }
  };
  return {
    add: (label, run) => void disposers.push({ label, run }),
    close: () => (closing ??= runAll()),
  };
}
