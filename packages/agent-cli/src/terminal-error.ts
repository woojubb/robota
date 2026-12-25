/**
 * How the text of an error reaches the terminal when this process prints it itself.
 *
 * A message can quote a model's reply, a file or another process: outside text, whose control
 * sequences a terminal obeys. The terminal interface shows such text through its sanitizer. A write
 * of such a message to stderr goes through here to the same one.
 */
import { sanitizeThemeProse } from '@robota-sdk/agent-ui-terminal';

/**
 * `text` with the control sequences removed. The interface exports its sanitizer as the one that also
 * makes one trimmed line of what it is given, so each line goes to it on its own: a message keeps its
 * lines and their indentation. A tab inside a line becomes a space, and spaces at its end go.
 */
export function forTerminal(text: string): string {
  return text
    .split('\n')
    .map((line) => `${/^[ \t]*/u.exec(line)?.[0] ?? ''}${sanitizeThemeProse(line)}`)
    .join('\n');
}

/** Writes what `error` says to stderr; `otherwise` stands in for a thrown value that is no error. */
export function writeTerminalError(error: unknown, otherwise?: string): void {
  const message = error instanceof Error ? error.message : (otherwise ?? String(error));
  process.stderr.write(`${forTerminal(message)}\n`);
}
