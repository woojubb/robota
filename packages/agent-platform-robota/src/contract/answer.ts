/** The results a caller hands back to a run, kept under what the platform takes. */
import {
  MAX_TOOL_OUTPUT_CHARS,
  outputText,
  type IAgentRunAnswer,
  type IAgentToolOutput,
  type IAgentToolResult,
} from './agent-run.js';

/** The body of a request may hold more (`MAX_BODY_BYTES`); the rest is room for what stands around them. */
const ANSWER_BYTES = 100_000;
/** What a result may shrink to: the line that says it was left out. */
const NO_ROOM = 'There was no room left for this result in this answer. Use what you have.';
const ROOM_FOR_REST = 400;
const CUT = ' … (cut to fit)';

const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** With the longest start of its text that takes at most `allowed` bytes; `undefined` for none. */
function shortened(result: IAgentToolOutput, allowed: number): IAgentToolOutput | undefined {
  const chars = [...outputText(result.output).slice(0, MAX_TOOL_OUTPUT_CHARS)];
  const upTo = (count: number) => ({ ...result, output: chars.slice(0, count).join('') + CUT });
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = upTo(middle);
    if (candidate.output.length <= MAX_TOOL_OUTPUT_CHARS && bytesOf(candidate) <= allowed)
      low = middle;
    else high = middle - 1;
  }
  return low === 0 ? undefined : upTo(low);
}

/**
 * The answer to what a run asked, measured in the bytes that are sent (Korean is three to a character,
 * quotes and line breaks are escaped). Every call still gets its result: the earlier ones keep what they
 * can, the later ones what is left, and none is left empty.
 */
export function answerWith(results: readonly IAgentToolResult[]): IAgentRunAnswer {
  let used = 2;
  const toolResults = results.map((result, index) => {
    const after = results.length - index - 1;
    const allowed = ANSWER_BYTES - used - after * ROOM_FOR_REST;
    let chosen = result;
    if (
      'output' in result &&
      (outputText(result.output).length > MAX_TOOL_OUTPUT_CHARS || bytesOf(result) + 1 > allowed)
    ) {
      chosen = shortened(result, allowed - 1) ?? { ...result, output: NO_ROOM, isError: true };
      if (bytesOf(chosen) + 1 > allowed) chosen = { ...result, output: '-', isError: true };
    }
    used += bytesOf(chosen) + 1;
    return chosen;
  });
  return { toolResults };
}
