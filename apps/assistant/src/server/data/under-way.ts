/** Work an object has begun beside what it writes, so that leaving can wait for its end. */
import { within } from '@robota-sdk/service-kit';

export function createUnderWay() {
  const open = new Set<Promise<void>>();
  return {
    begin(work: Promise<void>): void {
      const ended = work.catch(() => undefined).finally(() => open.delete(ended));
      open.add(ended);
    },
    /** Whether all of it ended in that time, what began meanwhile included. */
    async ended(ms: number): Promise<boolean> {
      const all = async () => {
        while (open.size > 0) await Promise.all([...open]);
      };
      return within(ms, all()).then(
        () => true,
        () => false,
      );
    },
  };
}
