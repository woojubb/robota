/** Milliseconds, and the clock they are counted on. */
export interface ITimes {
  every?: number;
  within?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export function askGuide(site: string, slug: string, times?: ITimes): Promise<string>;
export function checkLive(site: string, times?: ITimes): Promise<string>;
