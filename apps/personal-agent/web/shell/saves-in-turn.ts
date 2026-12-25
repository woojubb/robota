export interface ISavesInTurn<T extends object> {
  save(value: T): void;
  /** Whether something asked for is not stored yet, so what is read back now may be older. */
  underWay(): boolean;
}

/**
 * Saves of one value that replace it whole, sent one at a time: two under way at once may be stored in
 * either order. What is asked for during a save goes out once that has ended, and only the latest of it.
 */
export function savesInTurn<T extends object>(
  send: (value: T) => Promise<unknown>,
): ISavesInTurn<T> {
  let latest: T | undefined;
  let saving = false;
  const run = async (): Promise<void> => {
    saving = true;
    while (latest !== undefined) {
      const value = latest;
      latest = undefined;
      // One that failed is over as well: the next holds everything it held.
      await send(value).catch(() => undefined);
    }
    saving = false;
  };
  return {
    save(value) {
      latest = value;
      if (!saving) void run();
    },
    underWay: () => saving,
  };
}
