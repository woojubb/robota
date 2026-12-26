/**
 * The writes to a terminal stream that are made for a person to read.
 *
 * A message can quote a settings file, a model's reply or another process, and a terminal obeys the
 * control sequences in it. The terminal interface shows such text through its sanitizer, and each
 * function here that writes puts its text through the same one. A sentence of the CLI's own goes
 * through it too and comes out the same, so no caller has to decide which text is from outside.
 *
 * `terminal-output-single-entry.test.ts` refuses the ways around this file and `for-program.ts` which its
 * header names, in this package's own product source. Every other way passes it, and it cannot judge
 * everything: for one, whether a text that a person reads was given to this file.
 *
 * Two limits of the sanitizer. Characters that change the direction of text stay; they can reorder a
 * line on the screen. And a sequence that is opened and never closed takes the rest of its line with
 * it, words included. `nameForTerminal` is there for a name that must not lose any of it, such as the
 * folder of a trust decision: the caller writes the name out with it first.
 */
import { createInterface } from 'node:readline';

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
 * `name` with these characters written out, as in `<U+009D>`, by the properties that Unicode gives them:
 * control characters, format characters, every separator but the plain space, and those a display is to
 * ignore by default; and the empty Braille pattern. A terminal obeys some of them, and the others mostly
 * show as nothing or as a space. The class is wide on purpose, so it writes out a few that ordinary
 * names hold, such as the variation selector of an emoji; and it is not every blank there is, since a
 * letter or a symbol can be drawn as one. Letters and the marks on them stay, in every script.
 *
 * The `<` of a `<U+` that the name itself holds is written out too, so what reads as a written-out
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
  /** What holds when nobody answers, as one sentence: what was done, and what was not. */
  readonly unanswered: string;
  /** The stream the question stands on; stdout without it. */
  readonly on?: 'stdout' | 'stderr';
  /** Take the line as it is sent, with no editing and no history, also when both ends are a terminal. */
  readonly plain?: boolean;
}

/** Nobody answered a question. The message says so, and then what holds, in the words of who asked. */
export class QuestionNotAnsweredError extends Error {
  constructor(unanswered: string) {
    super(`The question was not answered. ${unanswered}`);
    this.name = 'QuestionNotAnsweredError';
  }
}

/** For a stream whose reader the same Ctrl-C ended: what is still said on it is lost, not a crash. */
const readerGone = (): void => undefined;

/**
 * Asks `question` and answers with the line read from stdin, which Enter ended.
 *
 * Rejects with {@link QuestionNotAnsweredError} when no such line comes: the input ends, had ended or
 * closes, or the person leaves with Ctrl-C. What was typed without Enter is no answer then. An input
 * that cannot be read rejects with its own reason, which is how a terminal that went away can show.
 *
 * Ctrl-C arrives as a key where the line can be edited, and as a signal where it cannot, as with
 * stdout in a pipe. What happens is decided here and not left to readline: its `question` rejects on
 * one runtime and never settles on another, and it hands on an unfinished line when the input ends.
 *
 * Not every question is asked here. `promptInput` in `cli-input.ts` follows another rule on purpose:
 * Ctrl-C there is a person leaving a setup, and ends the CLI with exit code 0 where the caller does not
 * take it itself. Among the others are a hidden prompt (`startup/hidden-prompt.ts`) and a question at the
 * controlling terminal (`secure/secure-terminal.ts`, `session-inventory/terminal-confirmation.ts`).
 */
export async function askOnTerminal(
  question: string,
  { unanswered, on = 'stdout', plain = false }: IQuestionOptions,
): Promise<string> {
  const input = process.stdin;
  const output = process[on];
  const prompt = createInterface({
    input,
    output,
    prompt: forTerminal(question),
    ...(plain ? { terminal: false, historySize: 0 } : {}),
  });
  let leave = (): void => undefined;
  try {
    return await new Promise<string>((answer, reject) => {
      leave = () => reject(new QuestionNotAnsweredError(unanswered));
      prompt.once('line', answer).once('close', leave).once('error', reject);
      // In front of the listener of readline, which passes an unfinished line on as a line.
      input.prependListener('end', leave).on('close', leave);
      process.on('SIGINT', leave);
      prompt.prompt();
      if (input.readableEnded || input.destroyed) leave();
    });
  } catch (error) {
    // Out of raw mode first; then what is said next starts on a line of its own.
    prompt.close();
    // On both streams, whichever one the question stood on: the command can still write to the other.
    for (const stream of [process.stdout, process.stderr])
      stream.off('error', readerGone).on('error', readerGone);
    output.write('\n');
    throw error;
  } finally {
    process.off('SIGINT', leave);
    input.off('end', leave).off('close', leave);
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
