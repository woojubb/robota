/**
 * What a delivery double records, and a way to await what arrives in it. `startup` is what the
 * sender of the frames is still doing: its failure ends a wait, which would otherwise get no frame.
 */
export function createFrameLog<TFrame>(startup: Promise<unknown>) {
  // Reported by the waits, so that a failure no case waits through is not left unhandled.
  startup.catch(() => undefined);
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
        startup.catch((error: unknown) => {
          watchers.delete(watch);
          reject(error);
        });
        watchers.add(watch);
        watch();
      });
    },
  };
}
