/**
 * What this package writes to a terminal stream for a person to read.
 *
 * A message can quote a settings file, a model's reply or another process, and a terminal obeys the
 * control sequences in it. The terminal interface shows such text through its sanitizer, and every
 * write here goes through the same one: text on stdout and stderr, a question, a diagnostic and a
 * warning. A sentence of the CLI's own goes through it too and comes out the same, so no caller has to
 * decide which text is from outside.
 *
 * Every write of the package goes through this folder or to a stream it handed out, which
 * `terminal-output-single-entry.test.ts` holds. What a program reads stands in `for-program.ts`, with
 * the reasons: it is written as it is.
 *
 * Two limits of the sanitizer. Characters that change the direction of text stay; they can reorder a
 * line on the screen. And a sequence that is opened and never closed takes the rest of its line with
 * it, words included. So the folder and the sources of a trust decision, and the machine that `session
 * release` and `secure migrate` name, are written out with `nameForTerminal` first.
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
 * `name` with each character that a terminal obeys or does not show written out, as in `<U+009D>`. For
 * the name of a folder or a machine in a question or a refusal: a person reads all of it, on one line,
 * and it takes nothing of the sentence around it away.
 */
export function nameForTerminal(name: string): string {
  return name.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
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

/** Hands `message` to Node's own warnings, which it prints on stderr unless they are turned off. */
export function writeProcessWarning(message: string): void {
  process.emitWarning(forTerminal(message));
}
