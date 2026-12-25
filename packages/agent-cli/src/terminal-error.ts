/**
 * How text from outside reaches a person's terminal when this process prints it itself.
 *
 * An error can quote a settings file, a model's reply or another process, and a terminal obeys the
 * control sequences in it. The terminal interface shows such text through its sanitizer. What the CLI
 * prints around it, before it opens or after it has closed, goes through here to the same one: the
 * message of an error, the lines of `PrintTerminal`, the notices of the startup, and the questions
 * about trust and resuming. A sentence of the CLI's own is written directly.
 *
 * Not altered, because a program reads it: what the headless and the broker entry report to the
 * process that started them, what `acp` and `mcp serve` log while they serve, and what a command puts
 * on stdout as its result, a model's answer in print mode included. A fatal crash is printed by Node.
 *
 * Two limits of the sanitizer. Characters that change the direction of text stay; they can reorder a
 * line on the screen. And a sequence that is opened and never closed takes the rest of its line with
 * it, words included.
 */
import { sanitizeThemeProse } from '@robota-sdk/agent-ui-terminal';

/**
 * `text` with the control sequences removed. The interface exports its sanitizer as the one that also
 * makes one trimmed line of what it is given, so what stands between the blanks at both ends of a line
 * goes to it on its own: lines, indentation and a space after a question stay. A tab between words
 * becomes a space.
 */
export function forTerminal(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[^ \t](?:.*[^ \t])?/su, (said) => sanitizeThemeProse(said)))
    .join('\n');
}

/** Writes one message to stderr. */
export function writeErrorLine(message: string): void {
  process.stderr.write(`${forTerminal(message)}\n`);
}

/** Writes what `error` says to stderr; `otherwise` stands in for a thrown value that is no error. */
export function writeTerminalError(error: unknown, otherwise?: string): void {
  writeErrorLine(error instanceof Error ? error.message : (otherwise ?? String(error)));
}
