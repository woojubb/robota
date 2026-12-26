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

/** An emoji, with the selector or the skin tone that belongs to it. */
const PICTURE = String.raw`(?=\p{Emoji})\p{Extended_Pictographic}(?:[\ufe0e\ufe0f]|\p{Emoji_Modifier})?`;
/** A letter of the Arabic script, which Persian and Urdu are written in too. */
const ARABIC_LETTER = String.raw`(?=\p{L})\p{Script=Arabic}`;
/** A mark on a letter, without those that show as nothing, the variation selectors among them. */
const SEEN_MARK = String.raw`(?:(?!\p{Default_Ignorable_Code_Point})\p{Mn})`;

/**
 * Where a character that has no shape of its own is seen by what it does to the ones beside it. The
 * fourth line begins with viramas, the signs that suppress a vowel in the scripts of India and Sri Lanka.
 * They are listed by hand, since JavaScript has no property for them. What this misses is written out.
 */
const SHAPES_WHAT_IS_BESIDE_IT = new RegExp(
  `(${[
    String.raw`${PICTURE}(?:\u200d${PICTURE})*`,
    String.raw`[0-9#*]\ufe0f\u20e3`,
    String.raw`${ARABIC_LETTER}${SEEN_MARK}*\u200c(?=${ARABIC_LETTER})`,
    String.raw`[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca][\u200c\u200d]`,
    String.raw`\u09b0\u200d(?=\u09cd)|\u0cb0\u200d(?=\u0ccd)`,
  ].join('|')})`,
  'u',
);

/** Unicode counts the empty Braille pattern, the last of these, as a symbol and not as a space. */
const HIDES_OR_MOVES =
  /<(?=U\+)|[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * `name` with what a terminal obeys or does not show written out, as in `<U+009D>`: control characters,
 * format characters, among them those that change the direction of text, line separators, half of a
 * surrogate pair, what Unicode has a display ignore by default, and the empty Braille pattern.
 *
 * The exception is a joiner, a non-joiner or a variation selector in a place where it can shape what is
 * beside it. A joiner and a selector stay in an emoji, a non-joiner between Arabic letters, a joiner or a
 * non-joiner after a virama, and a joiner between a Bengali or Kannada ra and its virama. Anywhere else
 * they are written out, in a few ordinary names too, such as one with a joiner in Khmer. So are the hidden
 * tags that spell the flag of England. The other letters and marks, and every space that has a width, stay.
 *
 * The place is all that is looked at. One that stays can still show as nothing: a non-joiner after an
 * Arabic letter that never joins the next, a joiner after a virama among Latin letters, or any of them
 * where the terminal does not shape the script. Letters of a script that is written from right to left
 * order the line, with the digits and signs between them, as they do anywhere. Nor do two different names
 * always look different: a no-break space looks like a plain one, a Cyrillic letter like a Latin one.
 *
 * The `<` of a `<U+` that the name itself holds is written out too, so each `<U+` in the result begins a
 * written-out character. For a name in a question or a refusal: nothing of it is removed, it breaks no
 * line, and it takes nothing of the sentence around it away.
 */
export function nameForTerminal(name: string): string {
  // Two steps and not one expression with lookarounds: a release of Bun matched such a one wrongly and let
  // a hidden character pass. Here a place that the first step misses is written out. The odd parts are
  // the places it found.
  return name
    .split(SHAPES_WHAT_IS_BESIDE_IT)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(HIDES_OR_MOVES, spelledOut)))
    .join('');
}

function spelledOut(character: string): string {
  return `<U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`;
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

/**
 * Nobody answered a question, or the answer could not be read, and then `cause` is why. The message says
 * which of the two it was, and then what holds, in the words of who asked.
 */
export class QuestionNotAnsweredError extends Error {
  constructor(unanswered: string, cause?: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      cause === undefined
        ? `The question was not answered. ${unanswered}`
        : `The answer could not be read (${reason}). ${unanswered}`,
      { cause },
    );
    this.name = 'QuestionNotAnsweredError';
  }
}

/** The streams that said, while a question stood or after one nobody answered, that a write failed. */
const unread = new WeakSet<NodeJS.WriteStream>();

/** For a stream whose reader is gone: what is still said on it is lost, not a crash. */
function readerGone(this: NodeJS.WriteStream): void {
  unread.add(this);
}

/**
 * Asks `question` and answers with the line read from stdin, which Enter ended.
 *
 * Rejects with {@link QuestionNotAnsweredError} when no such line comes: the input ends, had ended or
 * closes, or the person leaves with Ctrl-C. What was typed without Enter is no answer then. An input
 * that cannot be read is no answer either, and the error carries its reason; a terminal that went away
 * can show that way. Nor is a question answered once its own stream says that a write to it failed, as
 * a pipe does whose reader is gone: nobody can see it, so nobody is waited for.
 *
 * While the question stands, and after one that nobody answered, a failed write to stdout or stderr is
 * no crash, so the command can still say on the other stream what holds, and end. After an answer that
 * stays so for a stream that has failed by then: stdout fails each later write anew, and the command does
 * what the person agreed to, to its end. A first failure of the other stream is again for whoever deals
 * with it in the rest of the run.
 *
 * Ctrl-C arrives as a key where the line can be edited, and as a signal where it cannot, as with
 * stdout in a pipe. What happens is decided here and not left to readline: its `question` rejects on
 * one runtime and never settles on another, and it hands on an unfinished line when the input ends.
 * What ends a line is left to it: it also ends one at a pasted U+2028 or U+2029, so such a paste can
 * count as Enter.
 *
 * Another signal, such as the hang-up of a closed terminal, ends the process as it does anywhere, with
 * nothing said. Where the hang-up signal is ignored, a terminal that goes away may be noticed only at
 * the next write.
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
  // On both streams, whichever one the question stands on: the command can still write to the other.
  const streams = [process.stdout, process.stderr];
  for (const stream of streams) stream.off('error', readerGone).on('error', readerGone);
  let leave = (): void => undefined;
  try {
    const answered = await new Promise<string>((answer, reject) => {
      leave = () => reject(new QuestionNotAnsweredError(unanswered));
      prompt.once('line', answer).once('close', leave).once('error', reject);
      // In front of the listener of readline, which passes an unfinished line on as a line.
      input.prependListener('end', leave).on('close', leave);
      process.on('SIGINT', leave);
      output.once('error', leave);
      prompt.prompt();
      if (input.errored) reject(input.errored);
      if (input.readableEnded || input.destroyed || output.destroyed) leave();
    });
    for (const stream of streams) if (!unread.has(stream)) stream.off('error', readerGone);
    return answered;
  } catch (error) {
    // Out of raw mode first; then what is said next starts on a line of its own.
    prompt.close();
    output.write('\n');
    throw error instanceof QuestionNotAnsweredError
      ? error
      : new QuestionNotAnsweredError(unanswered, error);
  } finally {
    process.off('SIGINT', leave);
    input.off('end', leave).off('close', leave);
    output.off('error', leave);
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
