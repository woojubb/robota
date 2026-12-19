/** The results a service hands back to a run: all of one answer together under what the platform takes. */
import type { IToolResult } from './platform.js';

/** What a whole answer to the platform may hold: its limit is 128 KiB for the body, with room to spare. */
export const ANSWER_BYTES = 100_000;
/** What a result may shrink to: the line that says it was left out. */
const NO_ROOM = 'There was no room left for this result in this answer. Use what you have.';
const ROOM_FOR_REST = 400;

const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** The longest start of `output` that, as a result, takes at most `allowed` bytes; `undefined` for none. */
function shorten(result: IToolResult, allowed: number): IToolResult | undefined {
  const marker = ' … (cut to fit)';
  const chars = [...result.output];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = { ...result, output: chars.slice(0, middle).join('') + marker };
    if (bytesOf(candidate) <= allowed) low = middle;
    else high = middle - 1;
  }
  if (low === 0) return undefined;
  return { ...result, output: chars.slice(0, low).join('') + marker };
}

/**
 * Keeps all the results of one answer under what the platform takes, measured in the bytes that are sent
 * (Korean is three to a character, quotes and line breaks are escaped). Every call still gets an answer:
 * the earlier ones keep what they can, the later ones what is left, and none is left empty.
 */
export function fitResults(results: readonly IToolResult[], budget: number): IToolResult[] {
  const fitted: IToolResult[] = [];
  let used = 2;
  results.forEach((result, index) => {
    const after = results.length - index - 1;
    const allowed = budget - used - after * ROOM_FOR_REST;
    const size = bytesOf(result) + 1;
    let chosen = result;
    if (size > allowed) {
      chosen = shorten(result, allowed - 1) ?? {
        ...result,
        output: NO_ROOM,
        isError: true as const,
      };
      if (bytesOf(chosen) + 1 > allowed)
        chosen = { ...result, output: '-', isError: true as const };
    }
    used += bytesOf(chosen) + 1;
    fitted.push(chosen);
  });
  return fitted;
}
