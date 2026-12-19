export type TClock = () => Date;

export const systemClock: TClock = () => new Date();

export function utcDay(iso: string): string {
  return iso.slice(0, 10);
}

/** When the UTC day after the one of `iso` starts. */
export function nextUtcDay(iso: string): string {
  return `${utcDay(addMs(iso, 86_400_000))}T00:00:00.000Z`;
}

export function addMs(iso: string, ms: number): string {
  return new Date(new Date(iso).getTime() + ms).toISOString();
}
