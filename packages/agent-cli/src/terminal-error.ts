/**
 * How text from outside reaches a person's terminal when this process prints it itself.
 *
 * A message can quote a settings file, a model's reply or another process, and a terminal obeys the
 * control sequences in it. The terminal interface shows such text through its sanitizer. Of what the
 * command line writes, these go through here to the same one:
 *
 * - errors: what ends the CLI or the interface; what stops a start, other than one from a link; the
 *   failure of a print run, of `eval`, of `trust`, of the update check, of `session view`, of
 *   attaching, and of starting, stopping, renaming, linking or listing the events of a background
 *   session; a stream or transport of a server mode that fails; a provider or another resource of a
 *   run that does not close;
 * - warnings: those that the libraries send to the CLI's log, in every mode, and those about
 *   presets, themes, keybindings, plugins, trace propagation and where host keys are kept;
 * - the notices of a start about its output style, provider, model, fallbacks, helper, capabilities,
 *   context window and the session it resumes;
 * - `writeLine` and `writeError` of `PrintTerminal`, in which `doctor` prints its report;
 * - what `daemon`, `secure`, `mcp add`, `mcp login`, `mcp logout`, `usage` and `usage export` write to
 *   stderr, and `session release` to either stream;
 * - the questions about resuming, attaching and releasing, and the folder and the sources that a
 *   question about trust or `trust` shows.
 *
 * Every other write of the command line to a terminal is direct. That holds for a sentence of the
 * CLI's own in the groups above too, such as a usage line or what `--attach` says of an argument it
 * does not take, for a warning that a library or remote control emits as a warning of the process,
 * and for what `bin/agent.cjs` prints when the CLI does not load. The writes that a program may
 * read are direct as well: the lines that the headless and the broker entry, `acp` and `mcp serve`
 * write themselves, and the result of a command on stdout unless it is named above, a model's
 * answer in print mode included.
 *
 * Two limits of the sanitizer. Characters that change the direction of text stay; they can reorder a
 * line on the screen. And a sequence that is opened and never closed takes the rest of its line with
 * it, words included. So the folder and the sources of a trust decision, and the machine that `session
 * release` and `secure migrate` name, are written out with `nameForTerminal` first.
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

/** Writes one message to stderr. */
export function writeErrorLine(message: string): void {
  process.stderr.write(`${forTerminal(message)}\n`);
}

/** Writes what `error` says to stderr; `otherwise` stands in for a thrown value that is no error. */
export function writeTerminalError(error: unknown, otherwise?: string): void {
  writeErrorLine(error instanceof Error ? error.message : (otherwise ?? String(error)));
}
