/**
 * The writes to a terminal stream that are made for a person to read.
 *
 * A message can quote a settings file, a model's reply or another process, and a terminal obeys the
 * control sequences in it. The terminal interface shows such text through its sanitizer, and each
 * function here that writes puts its text through the same one. A sentence of the CLI's own goes
 * through it too and comes out the same, so no caller has to decide which text is from outside.
 *
 * `terminal-output-single-entry.test.ts` holds that a write of this package's own product source to a
 * terminal stream leaves through this file, through `for-program.ts`, or on a stream which that one
 * handed out for a named use. It holds no more than that, and its header says what it does not see: for
 * one, whether a text that a person reads was given to this file.
 *
 * Two limits of the sanitizer. Characters that change the direction of text stay; they can reorder a
 * line on the screen. And a sequence that is opened and never closed takes the rest of its line with
 * it, words included. `nameForTerminal` is there for a name that must not lose any of it, such as the
 * folder of a trust decision: the caller writes the name out with it first.
 */
import { createInterface } from 'node:readline/promises';

import { sanitizeThemeProse } from '@robota-sdk/agent-ui-terminal';

/**
 * `text` with the control sequences removed. The interface exports its sanitizer as the one that also
 * makes one trimmed line of what it is given, so what stands between the blanks at both ends of a line
 * goes to it on its own: lines, indentation and a space after a question stay, the wide spaces of
 * other scripts among them. A tab between words becomes a space.
 */
export function forTerminal(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line.replace(/[^\t\p{Zs}](?:.*[^\t\p{Zs}])?/su, (said) => sanitizeThemeProse(said)),
    )
    .join('\n');
}

/**
 * `name` with each character that a person cannot see for what it is written out, as in `<U+009D>`: one
 * that a terminal obeys, one that shows as nothing, and one that shows as a space but is not the plain
 * one. The `<` of a `<U+` that the name itself holds is written out too, so what reads as a written-out
 * character always is one. For a name in a question or a refusal: a person reads all of it, on one line,
 * and it takes nothing of the sentence around it away.
 */
export function nameForTerminal(name: string): string {
  return name.replace(
    // Unicode counts the empty Braille pattern, the last of these, as a symbol and not as a space.
    /<(?=U\+)|(?! )[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu,
    (character) =>
      `<U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`,
  );
}

/** Writes `text` to stdout: a report, a list, help, or what a command says it did. */
export function writeText(text: string): boolean {
  return process.stdout.write(forTerminal(text));
}

/** Writes `text` to stderr: an error, a warning, a notice, or how a command is used. */
export function writeErrorText(text: string): boolean {
  return process.stderr.write(forTerminal(text));
}

/** Writes one message and the end of its line to stderr. */
export function writeErrorLine(message: string): void {
  writeErrorText(`${message}\n`);
}

/** Writes what `error` says to stderr; `otherwise` stands in for a thrown value that is no error. */
export function writeTerminalError(error: unknown, otherwise?: string): void {
  writeErrorLine(error instanceof Error ? error.message : (otherwise ?? String(error)));
}

export interface IQuestionOptions {
  /** The stream the question stands on; stdout without it. */
  readonly on?: 'stdout' | 'stderr';
  /** Take the line as it is sent, with no editing and no history, also when both ends are a terminal. */
  readonly plain?: boolean;
}

/** Asks `question` and answers with the line read from stdin. */
export async function askOnTerminal(
  question: string,
  { on = 'stdout', plain = false }: IQuestionOptions = {},
): Promise<string> {
  const prompt = createInterface({
    input: process.stdin,
    output: process[on],
    ...(plain ? { terminal: false, historySize: 0 } : {}),
  });
  try {
    return await prompt.question(forTerminal(question));
  } finally {
    prompt.close();
  }
}

/**
 * Writes one diagnostic line to stderr. Through `console.error`, not the stream: while the terminal
 * interface is mounted, Ink intercepts the console and prints the line above its frame. A direct write
 * lands inside the live frame and corrupts the prompt.
 */
export function writeDiagnosticLine(line: string): void {
  // eslint-disable-next-line no-console -- the console is the channel Ink knows how to render around
  console.error(forTerminal(line));
}

/** Hands `message` to Node's own warnings; Node decides whether and how it prints them on stderr. */
export function writeProcessWarning(message: string): void {
  process.emitWarning(forTerminal(message));
}
