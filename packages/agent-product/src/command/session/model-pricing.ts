/** Format a token count with comma separators (e.g. "45,000"). */
export function formatTokens(count: number): string {
  return count.toLocaleString('en-US');
}
