/**
 * Shell-line segmentation for the `command` argument matcher.
 *
 * Split out of `argument-matchers.ts`, which owns HOW a pattern of a declared kind is compared with
 * an argument; this module owns the one question underneath the `command` kind — where a shell line
 * stops being ONE command. Two answers over the same quoting rules: whether a line carries a second
 * command at all ({@link hasUnquotedCommandSeparator}, the ALLOW direction's refusal), and what the
 * individual commands are ({@link splitCommandSegments}, which the DENY direction judges one by
 * one). Keeping both here is what keeps them agreeing on what a separator IS.
 *
 * No Node builtin: `agent-core` ships a browser bundle, and this is pure string work.
 */

/**
 * Does the command line carry a second command? A separator (`;`, `&`, `&&`, `|`, `||`, newline)
 * outside quotes, or a substitution (`$(`, backtick, `<(`, `>(`) outside SINGLE quotes — double
 * quotes do not stop the shell from running what is inside `"$(…)"`. A backslash outside single
 * quotes escapes the next character. `Bash(git *)` then does not match `git status; rm -rf /`.
 *
 * The anti-goal: refusal comes from RECOGNISING a separator, not from escaping more
 * characters in the glob — `*` in a pattern still stands for any run of characters, so the
 * pattern's author keeps writing `git *` and the gate keeps `git commit -m "a; b"` matchable.
 */
export function hasUnquotedCommandSeparator(command: string): boolean {
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote === "'") {
      if (char === "'") quote = undefined;
      continue;
    }
    if (char === '\\') {
      index += 1;
      continue;
    }
    const next = command[index + 1];
    if (char === '`' || (char === '$' && next === '(')) return true;
    if (quote === '"') {
      if (char === '"') quote = undefined;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === ';' || char === '|' || char === '\n') return true;
    if ((char === '<' || char === '>') && next === '(') return true;
    // `2>&1`, `<&0` and `&>log` are redirections, not a second command.
    if (char === '&') {
      const previous = command[index - 1];
      if (previous !== '>' && previous !== '<' && next !== '>') return true;
    }
  }
  return false;
}

/**
 * Cut a command line into the individual commands it runs: at every unquoted separator, and at
 * every substitution boundary — `$(…)`, `` `…` ``, `<(…)`, `>(…)` — whose contents are a command of
 * their own even inside double quotes. The quoting rules are `hasUnquotedCommandSeparator`'s, so
 * the two functions agree on what a separator IS; a separator the shell would treat as literal text
 * (single- or double-quoted, or backslash-escaped) does not cut, and a redirection (`2>&1`, `&>log`)
 * is not a cut either.
 *
 * Segment text is kept RAW (quotes included, ends trimmed): the pattern glob is written against the
 * command line as the caller wrote it, so unquoting here would change what `Bash(rm *)` compares
 * with. Empty segments are dropped.
 *
 * A shell comment gets a second reading ({@link commandsAfterComments}), because a quote in its text
 * opens nothing for the shell. Its commands are only ever added: not every shell takes `#` for a
 * comment, so what the line holds without that reading is judged as well.
 */
export function splitCommandSegments(command: string): string[] {
  const segments = readSegments(command);
  const after = commandsAfterComments(command);
  return after.length === 0 ? segments : [...new Set([...segments, ...after])];
}

/** The commands of a line in which a `#` is a character like any other. */
function readSegments(command: string): string[] {
  const scan = newScan();
  for (let index = 0; index < command.length; index += 1) {
    index = step(scan, command, index);
  }
  cut(scan);
  return scan.segments;
}

/**
 * The commands that follow the first comment of a line, read with every comment's text left out. A
 * comment runs to the end of its line, or to the backtick that closes the substitution it is in.
 */
function commandsAfterComments(command: string): string[] {
  let scan = newScan();
  let commented = false;
  let inBackticks = false;
  for (let index = 0; index < command.length; index += 1) {
    // Double quotes around a substitution do not reach into it: a comment in there is one all the same.
    const readsComments =
      scan.quote === undefined ||
      (scan.quote === '"' && (inBackticks || scan.substitutionDepth > 0));
    if (readsComments && startsComment(command, index)) {
      while (index < command.length && command[index] !== '\n') {
        if (inBackticks && command[index] === '`') break;
        index += 1;
      }
      // The commands before the first comment are in the plain reading already. Inside double quotes
      // the text goes on after the comment, so it stays one command with what came before.
      if (!commented) {
        scan = { ...scan, segments: [], current: scan.quote === undefined ? '' : scan.current };
      }
      commented = true;
      if (index >= command.length) break;
    }
    if (command[index] === '`' && scan.quote !== "'") inBackticks = !inBackticks;
    index = step(scan, command, index);
  }
  if (!commented) return [];
  cut(scan);
  return scan.segments;
}

/** A `#` starts a comment where it starts a word. */
function startsComment(command: string, index: number): boolean {
  return command[index] === '#' && (index === 0 || /[ \t\n;&|()<>`]/.test(command[index - 1]!));
}

/**
 * Consume the character at `index`, with any it takes with it, and return the last index consumed.
 * The order below IS the rule: single-quoted text and backslash escapes are literal first, a
 * substitution runs whatever quoting surrounds it next, double quotes only then suppress the
 * remaining separators. `hasUnquotedCommandSeparator` asks the same questions in the same order.
 */
function step(scan: IScanState, command: string, index: number): number {
  const literal = consumeLiteralText(scan, command, index);
  if (literal !== undefined) return literal;
  const substitution = consumeSubstitutionOpen(scan, command, index);
  if (substitution !== undefined) return substitution;
  if (consumeQuote(scan, command[index]!)) return index;
  const separator = consumeSeparator(scan, command, index);
  if (separator !== undefined) return separator;
  scan.current += command[index]!;
  return index;
}

function newScan(): IScanState {
  return { segments: [], current: '', quote: undefined, substitutionDepth: 0 };
}

/** The scanner's whole state: what has been cut off, what is being accumulated, and where it is. */
interface IScanState {
  segments: string[];
  current: string;
  quote: "'" | '"' | undefined;
  substitutionDepth: number;
}

/** End the segment under construction. An empty one is dropped, so `a ;; b` is two commands. */
function cut(scan: IScanState): void {
  const trimmed = scan.current.trim();
  if (trimmed !== '') scan.segments.push(trimmed);
  scan.current = '';
}

/**
 * Text that cannot be a boundary whatever follows: the body of a single-quoted run, and a
 * backslash with the character it escapes (which the shell honours inside double quotes too).
 * Returns the last index consumed, or `undefined` when this character is not literal text.
 */
function consumeLiteralText(scan: IScanState, command: string, index: number): number | undefined {
  const char = command[index]!;
  if (scan.quote === "'") {
    scan.current += char;
    if (char === "'") scan.quote = undefined;
    return index;
  }
  if (char === '\\') {
    const escaped = command[index + 1];
    scan.current += escaped === undefined ? char : char + escaped;
    return index + 1;
  }
  return undefined;
}

/**
 * A substitution runs its contents whatever quoting surrounds it — `"$(…)"` included — so it cuts
 * before the double-quote rule is consulted. Returns the last index consumed, else `undefined`.
 */
function consumeSubstitutionOpen(
  scan: IScanState,
  command: string,
  index: number,
): number | undefined {
  const char = command[index]!;
  if (char === '`') {
    cut(scan);
    return index;
  }
  if (char === '$' && command[index + 1] === '(') {
    cut(scan);
    scan.substitutionDepth += 1;
    return index + 1;
  }
  return undefined;
}

/** Enter or leave a quoted run, keeping the quote character in the segment text. */
function consumeQuote(scan: IScanState, char: string): boolean {
  if (scan.quote === '"') {
    scan.current += char;
    if (char === '"') scan.quote = undefined;
    return true;
  }
  if (char === "'" || char === '"') {
    scan.quote = char;
    scan.current += char;
    return true;
  }
  return false;
}

/**
 * The boundaries that only apply outside quotes: process substitution (`<(`, `>(`), the `)` that
 * closes one, and the plain separators `;` `|` `&` and newline. Returns the last index consumed,
 * else `undefined`.
 */
function consumeSeparator(scan: IScanState, command: string, index: number): number | undefined {
  const char = command[index]!;
  if ((char === '<' || char === '>') && command[index + 1] === '(') {
    cut(scan);
    scan.substitutionDepth += 1;
    return index + 1;
  }
  if (char === ')' && scan.substitutionDepth > 0) {
    cut(scan);
    scan.substitutionDepth -= 1;
    return index;
  }
  if (char === ';' || char === '|' || char === '\n') {
    cut(scan);
    return index;
  }
  if (char === '&' && startsASecondCommand(command, index)) {
    cut(scan);
    return index;
  }
  return undefined;
}

/** `2>&1`, `<&0` and `&>log` are redirections, not a second command. */
function startsASecondCommand(command: string, index: number): boolean {
  const previous = command[index - 1];
  return previous !== '>' && previous !== '<' && command[index + 1] !== '>';
}
