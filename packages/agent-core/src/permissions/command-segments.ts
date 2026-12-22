/**
 * Shell-line segmentation for the `command` argument matcher.
 *
 * Split out of `argument-matchers.ts`, which owns HOW a pattern of a declared kind is compared with
 * an argument; this module owns the one question underneath the `command` kind — where a shell line
 * stops being ONE command. One scanner answers every question about a line ({@link scanCommandLine}),
 * so the answers agree on what a separator IS: whether a line carries a second command at all
 * ({@link hasUnquotedCommandSeparator}, the ALLOW direction's refusal), what the individual commands
 * are ({@link splitCommandSegments}, which the DENY direction judges one by one), and whether the
 * line has a comment ({@link hasShellComment}).
 *
 * No Node builtin: `agent-core` ships a browser bundle, and this is pure string work.
 */

type TQuote = "'" | '"';

/** A here-document whose body starts after the line that opens it. */
interface IHeredoc {
  delimiter: string;
  stripTabs: boolean;
}

/**
 * A context the scanner is inside. `subst` covers `$(…)`, `<(…)` and `>(…)`; `brace` a `${…}`;
 * `backtick` a `` `…` ``; `heredoc` the body of a here-document, which is expanded but not quoted.
 * Closing a frame resumes the quote that was open when it opened.
 */
interface IFrame {
  kind: 'subst' | 'brace' | 'backtick' | 'heredoc';
  resume: TQuote | undefined;
  /** Open parentheses a `subst` frame has seen, which its `)` must balance first. */
  parens: number;
  /** A `subst` frame opened by `$((`: arithmetic, where `#` is text. */
  arithmetic?: boolean;
  heredoc?: IHeredoc;
}

/** The scanner's whole state: what has been cut off, what is being accumulated, and where it is. */
interface IScan {
  segments: string[];
  current: string;
  quote: TQuote | undefined;
  frames: IFrame[];
  /** Inside a comment: the text runs to the newline, and quotes and backticks in it are text. */
  comment: boolean;
  commented: boolean;
  /** A separator or substitution was seen outside single quotes. */
  separated: boolean;
  /** The character before the next one, as the shell reads word boundaries (a backslash escapes). */
  previous: string;
  /** Here-documents opened on the current line, whose bodies follow its newline in order. */
  pendingHeredocs: IHeredoc[];
  /** Where the line being read starts, for matching a here-document's delimiter line. */
  lineStart: number;
}

interface IScanResult {
  segments: string[];
  separated: boolean;
  commented: boolean;
}

/** A here-document operator (`<<`, `<<-`) and its delimiter word, quoted or not. */
const HEREDOC_OPERATOR = /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|()<>'"\\\n]+))/y;

/**
 * Does the command line carry a second command? A separator (`;`, `&`, `&&`, `|`, `||`, newline)
 * outside quotes, or a substitution (`$(`, backtick, `<(`, `>(`) outside SINGLE quotes — double
 * quotes do not stop the shell from running what is inside `"$(…)"`. A backslash outside single
 * quotes escapes the next character. A comment ends at its newline, and a separator or substitution
 * in its text refuses too, since some shells do not read `#` as a comment at all. `Bash(git *)` then
 * does not match `git status; rm -rf /`.
 *
 * The anti-goal: refusal comes from RECOGNISING a separator, not from escaping more
 * characters in the glob — `*` in a pattern still stands for any run of characters, so the
 * pattern's author keeps writing `git *` and the gate keeps `git commit -m "a; b"` matchable.
 */
export function hasUnquotedCommandSeparator(command: string): boolean {
  return scanCommandLine(command).separated;
}

/**
 * Cut a command line into the individual commands it runs: at every unquoted separator, and at
 * every substitution boundary — `$(…)`, `` `…` ``, `<(…)`, `>(…)` — whose contents are a command of
 * their own even inside double quotes. The quoting rules are the scanner's, so this and
 * `hasUnquotedCommandSeparator` agree on what a separator IS; a separator the shell would treat as
 * literal text (single- or double-quoted, backslash-escaped, or inside `${…}`) does not cut, and a
 * redirection (`2>&1`, `&>log`) is not a cut either.
 *
 * Text is never dropped. A comment's text stays in its segment, because the scanner does not know
 * every shell's comment rule and a command it cannot rule out must stay visible to the deny rules.
 * Segment text is kept RAW (quotes included, ends trimmed): the pattern glob is written against the
 * command line as the caller wrote it, so unquoting here would change what `Bash(rm *)` compares
 * with. Empty segments are dropped.
 */
export function splitCommandSegments(command: string): string[] {
  return scanCommandLine(command).segments;
}

/**
 * Whether the command line has a comment: a `#` the shell reads as the start of one. The read-only
 * check refuses such a line outright, since the comment's text is not inspected.
 */
export function hasShellComment(command: string): boolean {
  return scanCommandLine(command).commented;
}

/** One pass over the line; every exported question above is an answer read off this scan. */
function scanCommandLine(command: string): IScanResult {
  const scan: IScan = {
    segments: [],
    current: '',
    quote: undefined,
    frames: [],
    comment: false,
    commented: false,
    separated: false,
    previous: '',
    pendingHeredocs: [],
    lineStart: 0,
  };
  for (let index = 0; index < command.length; index += 1) {
    index = step(scan, command, index);
  }
  cut(scan);
  return { segments: scan.segments, separated: scan.separated, commented: scan.commented };
}

/**
 * Consume the character at `index` (and any it takes with it) and return the last index consumed.
 * The order below IS the rule: a here-document body and a comment each have their own reading; a
 * single-quoted body is literal; a backslash escapes the next character; a substitution or a
 * parameter expansion runs whatever quoting surrounds it; double quotes only then suppress the
 * remaining separators.
 */
function step(scan: IScan, command: string, index: number): number {
  const char = command[index]!;
  const previous = scan.previous;
  scan.previous = char;
  const top = scan.frames[scan.frames.length - 1];
  if (top?.heredoc !== undefined) return heredocStep(scan, command, index, top);
  if (scan.comment) return commentStep(scan, command, index, top);
  if (scan.quote === "'") {
    scan.current += char;
    if (char === "'") scan.quote = undefined;
    return index;
  }
  if (char === '\\') return escape(scan, command, index, previous);
  if (char === '`') {
    backtick(scan);
    return index;
  }
  if (scan.quote === undefined && char === '#' && startsComment(top, previous)) {
    scan.comment = true;
    scan.commented = true;
    scan.current += char;
    return index;
  }
  const next = command[index + 1];
  if (char === '$' && next === '(') {
    // `$((` is arithmetic, where zsh and bash read `#` as a number sign, not a comment, and it
    // starts no command, so it is text: no cut, and its `#` is not a comment.
    if (command[index + 2] === '(') {
      scan.current += '$((';
      pushFrame(scan, 'subst', true);
      scan.previous = '(';
      return index + 2;
    }
    separate(scan);
    pushFrame(scan, 'subst');
    scan.previous = '(';
    return index + 1;
  }
  if (char === '$' && next === '{') {
    scan.current += '${';
    pushFrame(scan, 'brace');
    scan.previous = '{';
    return index + 1;
  }
  if (scan.quote === '"') {
    scan.current += char;
    if (char === '"') scan.quote = undefined;
    return index;
  }
  if (char === "'" || char === '"') {
    scan.quote = char;
    scan.current += char;
    return index;
  }
  if ((char === '<' || char === '>') && next === '(') {
    separate(scan);
    pushFrame(scan, 'subst');
    scan.previous = '(';
    return index + 1;
  }
  if (char === '<' && next === '<' && command[index + 2] !== '<') {
    const heredoc = readHeredocOperator(scan, command, index);
    if (heredoc !== undefined) return heredoc;
  }
  return plainStep(scan, command, index, top);
}

/** Characters outside every quoted or nested context: separators, a `)` or `}` that closes a frame, and text. */
function plainStep(scan: IScan, command: string, index: number, top: IFrame | undefined): number {
  const char = command[index]!;
  if (char === ';' || char === '|') {
    separate(scan);
    return index;
  }
  if (char === '\n') {
    separate(scan);
    startPendingHeredoc(scan, index);
    return index;
  }
  if (char === '&' && startsASecondCommand(command, index)) {
    separate(scan);
    return index;
  }
  if (char === '(' && top?.kind === 'subst') top.parens += 1;
  if (char === ')' && top?.kind === 'subst' && top.parens === 0) {
    if (top.arithmetic) {
      // `$((…))` ends at its second `)`; the text stays in the segment, and no command is cut.
      if (command[index + 1] === ')') {
        popFrame(scan);
        scan.current += '))';
        scan.previous = ')';
        return index + 1;
      }
    } else {
      popFrame(scan);
      separate(scan);
      return index;
    }
  }
  if (char === ')' && top?.kind === 'subst' && top.parens > 0) top.parens -= 1;
  if (char === '}' && top?.kind === 'brace') popFrame(scan);
  scan.current += char;
  return index;
}

/**
 * Inside a comment the text is inert except where the shell still acts on it: a newline ends the
 * comment, a separator still cuts (cmd reads `dir # & del x` as two commands), and a backtick or a
 * substitution is still reported as a boundary. A quote in the text is not a quote.
 */
function commentStep(scan: IScan, command: string, index: number, top: IFrame | undefined): number {
  const char = command[index]!;
  const next = command[index + 1];
  if (char === '\n') {
    scan.comment = false;
    separate(scan);
    startPendingHeredoc(scan, index);
    return index;
  }
  if (char === '`') {
    if (top?.kind === 'backtick') {
      scan.comment = false;
      backtick(scan);
    } else {
      separate(scan);
    }
    return index;
  }
  if ((char === '$' || char === '<' || char === '>') && next === '(') {
    separate(scan);
    return index + 1;
  }
  if (char === ';' || char === '|' || (char === '&' && startsASecondCommand(command, index))) {
    separate(scan);
    return index;
  }
  scan.current += char;
  return index;
}

/**
 * A here-document body is expanded like double-quoted text, except that its quotes are literal: a
 * `$(…)` or backtick in it runs a command, and its separators still cut. The body ends at a line
 * that is the delimiter (leading tabs ignored for `<<-`); a quoted delimiter is not expanded, which
 * is stricter here than the shell, so a command in it is still seen.
 */
function heredocStep(scan: IScan, command: string, index: number, frame: IFrame): number {
  const char = command[index]!;
  const next = command[index + 1];
  if (char === '\n') {
    const line = command.slice(scan.lineStart, index);
    const heredoc = frame.heredoc!;
    const text = heredoc.stripTabs ? line.replace(/^\t+/, '') : line;
    separate(scan);
    if (text === heredoc.delimiter) {
      popFrame(scan);
      startPendingHeredoc(scan, index);
    } else {
      scan.lineStart = index + 1;
    }
    return index;
  }
  if (char === '$' && next === '(') {
    separate(scan);
    pushFrame(scan, 'subst');
    scan.previous = '(';
    return index + 1;
  }
  if (char === '`') {
    backtick(scan);
    return index;
  }
  if (char === '\\' && next !== undefined && '$`\\\n'.includes(next)) {
    scan.current += char + next;
    scan.previous = '\\';
    return index + 1;
  }
  if (char === ';' || char === '|' || (char === '&' && startsASecondCommand(command, index))) {
    separate(scan);
    return index;
  }
  scan.current += char;
  return index;
}

/**
 * Record a here-document operator and keep its text. Returns the index of the operator's last
 * character, or `undefined` when no delimiter follows, so the caller reads the `<` as text.
 */
function readHeredocOperator(scan: IScan, command: string, index: number): number | undefined {
  HEREDOC_OPERATOR.lastIndex = index;
  const match = HEREDOC_OPERATOR.exec(command);
  if (match === null) return undefined;
  const delimiter = match[2] ?? match[3] ?? match[4] ?? '';
  scan.pendingHeredocs.push({ delimiter, stripTabs: match[1] === '-' });
  scan.current += match[0];
  scan.previous = match[0][match[0].length - 1]!;
  return index + match[0].length - 1;
}

/** A backslash escapes the next character, which stays literal text. A backslash-newline joins two lines. */
function escape(scan: IScan, command: string, index: number, previous: string): number {
  const next = command[index + 1];
  if (next === undefined) {
    scan.current += '\\';
    return index;
  }
  scan.current += `\\${next}`;
  // A joined line reads as the line it continues: `a \⏎# x` keeps the blank before the `#`.
  scan.previous = next === '\n' ? previous : '\\';
  return index + 1;
}

/**
 * A backtick opens a substitution, or closes the one open. Inside a comment only a closing backtick
 * acts (see {@link commentStep}).
 */
function backtick(scan: IScan): void {
  separate(scan);
  const top = scan.frames[scan.frames.length - 1];
  if (top?.kind === 'backtick') {
    popFrame(scan);
  } else {
    pushFrame(scan, 'backtick');
  }
}

/** Open a context: its contents start outside quotes, and the quote interrupted resumes at its close. */
function pushFrame(scan: IScan, kind: IFrame['kind'], arithmetic = false): void {
  scan.frames.push({ kind, resume: scan.quote, parens: 0, arithmetic });
  scan.quote = undefined;
}

/** Close the innermost context, restoring the quote it interrupted. */
function popFrame(scan: IScan): void {
  const frame = scan.frames.pop();
  scan.quote = frame?.resume;
}

/** Start the next pending here-document body after the newline at `index`. */
function startPendingHeredoc(scan: IScan, index: number): void {
  const heredoc = scan.pendingHeredocs.shift();
  if (heredoc === undefined) return;
  scan.frames.push({ kind: 'heredoc', resume: undefined, parens: 0, heredoc });
  scan.lineStart = index + 1;
}

/**
 * Whether the `#` starts a comment: it begins a word, so the character before it is blank, an
 * operator, `(` or a backtick, or nothing. Other characters — `\r`, NBSP, vertical tab, form feed,
 * a backslash — are not blanks to the shell, so the `#` is part of a word. Inside `${…}` a `#` is
 * text. Only a `#` that is a comment in every shell this matches is read as one.
 */
function startsComment(top: IFrame | undefined, previous: string): boolean {
  if (top?.kind === 'brace' || top?.arithmetic === true) return false;
  return previous === '' || /[ \t\n;&|()<>`]/.test(previous);
}

/** End the segment under construction. An empty one is dropped, so `a ;; b` is two commands. */
function cut(scan: IScan): void {
  const trimmed = scan.current.trim();
  if (trimmed !== '') scan.segments.push(trimmed);
  scan.current = '';
}

/** A boundary the shell acts on: the segment ends, and the line is separated. */
function separate(scan: IScan): void {
  cut(scan);
  scan.separated = true;
}

/** `2>&1`, `<&0` and `&>log` are redirections, not a second command. */
function startsASecondCommand(command: string, index: number): boolean {
  const previous = command[index - 1];
  return previous !== '>' && previous !== '<' && command[index + 1] !== '>';
}
