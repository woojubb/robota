/**
 * The writes to a terminal stream that are made as they are, because a program reads them and needs the
 * bytes it was promised. A write names its kind and a stream handed out names its use, and a name that is
 * not in one of the two tables does not compile. A program that shows a person what it read here has to
 * sanitize it itself.
 *
 * `terminal-output-single-entry.test.ts` refuses the ways around this file and `for-person.ts` which its
 * header names, in this package's own product source. Every other way passes it, and it cannot judge
 * everything: for one, whether the kind of a write fits, or what is done with a stream.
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
    why:
      'The answer of a print run is the input of what follows it: as JSON wherever it goes, and as text ' +
      'to a pipe or a file. As text on a terminal a person reads it, and `for-person.ts` writes it.',
  },
  'launcher-log': {
    to: 'stderr',
    why:
      'The process that started this one reads or keeps it: an editor the log of `acp`, for example, a ' +
      'launcher why a headless runtime or the broker ended, or the keeper of a hosted worker the line ' +
      'that says where it listens.',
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

/** The same for a use whose terminal was opened apart from the streams of this process. */
export function openedTerminalWriter(
  _use: Extract<TStreamUse, 'typed-line'>,
  descriptor: number,
): WriteStream {
  return new WriteStream(descriptor);
}
