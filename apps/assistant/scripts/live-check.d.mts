export function isAssistant(health: unknown): boolean;
export function wallClock(at: number, zone: string): { date: string; time: string };
export function reminderMoment(now: number): number;
export function checkLive(
  site: string,
  token: string | undefined,
  options?: {
    /** Milliseconds between two tries. */
    every?: number;
    requireAnswer?: boolean;
  },
): Promise<string>;
