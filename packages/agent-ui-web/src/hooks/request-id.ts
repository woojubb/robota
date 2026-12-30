let sequence = 0;

/** Shared by mounted clients and their replacements, even in the same millisecond. */
export function nextRequestId(prefix: string): string {
  sequence += 1;
  return `${prefix}_${sequence}_${Date.now()}`;
}
