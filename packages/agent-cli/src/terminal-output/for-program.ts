/**
 * What this package writes to a terminal stream for a program, exactly as it is.
 *
 * Every write of the package to stdout, stderr or the terminal goes through this folder or to a stream
 * it handed out, which `terminal-output-single-entry.test.ts` holds: text for a person goes through
 * `for-person.ts`, which takes the control sequences out, and the rest through here, because a program
 * needs the bytes it was promised. A write names its kind and a stream handed out names its use, and a
 * name that is not in one of the two tables does not compile. A program that shows a person what it
 * read here has to sanitize it itself.
 *
 * Nothing here loads the terminal interface: the broker entry reports through this file, and is
 * started for each state root without the cost of that package.
 */
import { WriteStream } from 'node:tty';

type TStreamName = 'stdout' | 'stderr';

/** The kinds of a write that is not for a person, each with its stream and why a program reads it. */
const WRITES = {
  'json-result': {
    to: 'stdout',
    why: 'Whoever ran the command asked for JSON, and parses it.',
  },
  'print-answer': {
    to: 'stdout',
    why: 'A print run stands in a pipe: its answer, as text or as JSON, is the input of what follows.',
  },
  'launcher-log': {
    to: 'stderr',
    why:
      'The process that started this one reads or keeps it: the client of `acp` and `mcp serve` their ' +
      'log, the desktop app and the CLI why a headless runtime, its worker or the broker ended, and ' +
      'the keeper of a hosted worker the line that says where it listens.',
  },
  'telemetry-record': {
    to: 'stderr',
    why: 'A collector parses it: the console exporter, on by a setting only, writes one record a line.',
  },
  'erased-key': {
    to: 'stdout',
    why: 'The terminal acts on it: it takes the last typed character off the line again.',
  },
} as const satisfies Readonly<Record<string, { readonly to: TStreamName; readonly why: string }>>;

/** The uses that need a stream itself, each with the streams it gets and why a write is not enough. */
const STREAM_USES = {
  protocol: {
    streams: ['stdout', 'stderr'],
    why:
      'A client speaks a protocol with this process over stdin and stdout. Its frames need the ' +
      'backpressure of the stream, and every other write to stdout has to go to stderr meanwhile.',
  },
  'hosted-worker': {
    streams: ['stdout', 'stderr'],
    why:
      'A CLI in a task VM writes them: its bytes are passed on as they come, those of its terminal ' +
      'interface included, and its terminal follows the size of this one.',
  },
  'typed-line': {
    streams: ['stderr'],
    why:
      'A secret or a yes is typed at the terminal itself, in raw mode: the lines need their carriage ' +
      'return, and the echo and the screen are controlled.',
  },
  flush: {
    streams: ['stdout', 'stderr'],
    why: 'An empty write says when everything written before it has been handed on, or will not be.',
  },
} as const satisfies Readonly<
  Record<string, { readonly streams: readonly TStreamName[]; readonly why: string }>
>;

export type TProgramWrite = keyof typeof WRITES;
export type TStreamUse = keyof typeof STREAM_USES;

/** Writes `text` as it is; `written` hears when it has been handed on, or why it was not. */
export function writeForProgram(
  kind: TProgramWrite,
  text: string,
  written?: (error?: Error | null) => void,
): boolean {
  const stream = process[WRITES[kind].to];
  return written === undefined ? stream.write(text) : stream.write(text, written);
}

/** The streams of this process that `use` needs, and no other. */
export function streamsFor<TUse extends TStreamUse>(
  use: TUse,
): Pick<NodeJS.Process, (typeof STREAM_USES)[TUse]['streams'][number]> {
  const streams = STREAM_USES[use].streams.map((name) => [name, process[name]]);
  return Object.fromEntries(streams) as ReturnType<typeof streamsFor<TUse>>;
}

/** For `typed-line` where the controlling terminal was opened apart from the streams of this process. */
export function openedTerminalWriter(descriptor: number): WriteStream {
  return new WriteStream(descriptor);
}
