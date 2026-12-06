export type TClock = () => Date;

export const systemClock: TClock = () => new Date();

export function utcDay(iso: string): string {
  return iso.slice(0, 10);
}

export function addMs(iso: string, ms: number): string {
  return new Date(new Date(iso).getTime() + ms).toISOString();
}
