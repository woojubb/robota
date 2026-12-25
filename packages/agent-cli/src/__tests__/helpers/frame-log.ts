/** What a delivery double records, and a way to await what arrives in it. */
export function createFrameLog<TFrame>() {
  const frames: TFrame[] = [];
  const watchers = new Set<() => void>();
  return {
    frames,
    record(frame: TFrame): void {
      frames.push(frame);
      for (const watch of [...watchers]) watch();
    },
    /** Resolves with the first value `read` finds, reading now and again after each frame. */
    until<TValue>(read: () => TValue | undefined): Promise<TValue> {
      return new Promise<TValue>((resolve, reject) => {
        const watch = (): void => {
          try {
            const value = read();
            if (value === undefined) return;
            watchers.delete(watch);
            resolve(value);
          } catch (error) {
            watchers.delete(watch);
            reject(error);
          }
        };
        watchers.add(watch);
        watch();
      });
    },
  };
}
