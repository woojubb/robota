/**
 * Parse the `<when>` portion of `/schedule` into a cron expression croner accepts.
 *
 * Two forms:
 *   in <N><unit> <instruction>     — one-shot, fires once at now + duration (s|m|h|d)
 *   cron "<expr>" <instruction>    — recurring, a standard cron expression
 */

export interface IScheduleSpec {
  cronExpression: string;
  instruction: string;
  recurring: boolean;
}

export type TScheduleParseResult = { ok: true; spec: IScheduleSpec } | { ok: false; error: string };

const DURATION_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const USAGE =
  'Usage: /schedule in <N><s|m|h|d> <instruction>  |  /schedule cron "<expr>" <instruction>';

const QUOTE = /["']/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;

/**
 * Read `"<value>"` from the start of `text`: the value, closed by the next quote of either kind, and
 * the text after it. An empty value is not one.
 *
 * The model composes these arguments, so a reader passes over them once and never gives a character
 * back: whatever the argument holds, reading it takes time in proportion to its length.
 */
export function readQuoted(text: string): { value: string; rest: string } | undefined {
  if (!QUOTE.test(text.charAt(0))) return undefined;
  const inside = text.slice(1);
  const length = inside.search(QUOTE);
  if (length < 1) return undefined;
  return { value: inside.slice(0, length), rest: inside.slice(length + 1) };
}

/** What follows the whitespace `text` starts with; undefined without such whitespace. */
export function readPastSpace(text: string): string | undefined {
  const after = text.trimStart();
  return after.length < text.length ? after : undefined;
}

/** The instruction that ends a trimmed argument: set apart by whitespace, and on one line. */
export function readInstruction(text: string): string | undefined {
  const instruction = readPastSpace(text);
  return instruction && !LINE_BREAK.test(instruction) ? instruction : undefined;
}

export function parseScheduleSpec(args: string, now: number): TScheduleParseResult {
  const trimmed = args.trim();
  if (trimmed.length === 0) return { ok: false, error: USAGE };

  if (trimmed.startsWith('in ')) {
    const rest = trimmed.slice(3).trim();
    const spaceIdx = rest.indexOf(' ');
    if (spaceIdx === -1) return { ok: false, error: `Missing instruction. ${USAGE}` };
    const durationToken = rest.slice(0, spaceIdx);
    const instruction = rest.slice(spaceIdx + 1).trim();
    const match = /^(\d+)(s|m|h|d)$/.exec(durationToken);
    if (!match) return { ok: false, error: `Invalid duration "${durationToken}". ${USAGE}` };
    if (instruction.length === 0) return { ok: false, error: `Missing instruction. ${USAGE}` };
    const fireAt = new Date(now + parseInt(match[1]!, 10) * DURATION_MS[match[2]!]!);
    if (Number.isNaN(fireAt.getTime())) {
      return { ok: false, error: `Duration "${durationToken}" is too long. ${USAGE}` };
    }
    return {
      ok: true,
      spec: {
        cronExpression: fireAt.toISOString(),
        instruction,
        recurring: false,
      },
    };
  }

  if (trimmed.startsWith('cron ')) {
    const expression = readQuoted(trimmed.slice(5).trimStart());
    const instruction = expression && readInstruction(expression.rest);
    if (!instruction) {
      return { ok: false, error: `cron form needs a quoted expression. ${USAGE}` };
    }
    return {
      ok: true,
      spec: { cronExpression: expression.value.trim(), instruction, recurring: true },
    };
  }

  return { ok: false, error: USAGE };
}
