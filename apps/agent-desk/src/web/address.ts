/** A part of an address as it was meant, unless it is broken. */
export function readPart(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}
