/** The calls an object makes to the outside, at each of which a test can lose it. */

export function createLosing() {
  const calls: string[] = [];
  let next: { at: (call: string, index: number) => boolean; arrived: boolean } | undefined;
  let reached: () => void = () => undefined;

  return {
    /** In the order in which they were made. */
    calls,
    /** The object is lost at the first call that fits: what it asked may have arrived, its answer never does. */
    at(fits: (call: string, index: number) => boolean, arrived: boolean): Promise<void> {
      next = { at: fits, arrived };
      return new Promise((resolve) => (reached = resolve));
    },
    async through<T>(call: string, work: () => Promise<T>): Promise<T> {
      calls.push(call);
      if (!next?.at(call, calls.length - 1)) return work();
      const { arrived } = next;
      next = undefined;
      if (arrived) await work();
      reached();
      return new Promise<T>(() => undefined);
    },
  };
}
