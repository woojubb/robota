import { Writable } from 'node:stream';
import { RUNTIME_SHUTDOWN_TIMEOUT_MS, type TSessionShutdownTimer } from '@robota-sdk/agent-framework';

import { installCliDiagnostics } from '../bootstrap-diagnostics.js';
import { writeErrorLine, writeErrorText } from '../terminal-output/for-person.js';
import { streamsFor } from '../terminal-output/for-program.js';
import { exitAfterFlush, flushed } from './print-mode.js';
import { reported } from './session-shutdown.js';
import { leaveUnreadPipesAtExit, writeWithoutWaiting } from './unread-pipe.js';

/**
 * How a write fails whose reader has closed its end. Which one comes depends on the platform, on the
 * kind of pipe and on whether the reader left something unread. `EAGAIN` is what Node makes of the
 * answer of Windows that the pipe is being closed.
 */
const READER_GONE = new Set(['EPIPE', 'ECONNRESET', 'EOF', 'EAGAIN', 'ERR_STREAM_DESTROYED']);

function saysReaderGone(error: unknown): boolean {
  return error instanceof Error && READER_GONE.has((error as NodeJS.ErrnoException).code ?? '');
}

// Allow as much unread output as one maximum-size MCP input frame. A single large reply
// can cross this threshold. A peer must drain it before adding more, even in one input batch.
const UNREAD_OUTPUT_BYTES = 10 * 1024 * 1024;

type TWritten = (error?: Error | null) => void;

class ProtocolWriter extends Writable {
  override write(
    chunk: string | Uint8Array,
    encodingOrWritten?: BufferEncoding | TWritten,
    callback?: TWritten,
  ): boolean {
    // The carrier sends concurrently. Once a send is waiting for drain, each further send
    // would retain a frame and another pair of listeners. Fail the carrier synchronously so
    // it stops accepting sends. The empty flush marker still follows all accepted frames.
    if (this.writableNeedDrain && chunk.length > 0) {
      const error = new Error('The client left too much protocol output unread.');
      this.emit('error', error);
      const written = typeof encodingOrWritten === 'function' ? encodingOrWritten : callback;
      written?.(error);
      return false;
    }
    return typeof encodingOrWritten === 'function'
      ? super.write(chunk, encodingOrWritten)
      : super.write(chunk, encodingOrWritten ?? 'utf8', callback);
  }
}

/** The output of a mode whose client speaks a protocol with it over stdout. */
export interface IProtocolOutput {
  readonly protocol: Writable;
  /**
   * Whether `error` says no more than that the client has closed its end of this output: its own choice
   * and no failure, whether the mode still serves it or is leaving. The same error of anything else the
   * run writes to, while the client still reads, is not that.
   */
  readerIsGone(error: unknown): boolean;
  /** Why the protocol's output was lost, when that was not the client closing its end. */
  failure(): Error | undefined;
  /**
   * From here on a client that reads neither stdout nor stderr does not stop this process. Before it,
   * a refusal to start is written whole before the process exits. The runtime's diagnostics, which
   * `cliName` begins, take the same way to stderr as the notices from then on.
   */
  startServing(cliName: string): void;
  restore(): void;
}

/** What a mode that serves its client over this output needs of it. */
export type TServedOutput = Pick<IProtocolOutput, 'protocol' | 'readerIsGone'>;

/**
 * Reserve process stdout for MCP before normal CLI startup can emit a notice.
 *
 * A write that fails is heard on the protocol stream by the carrier that made it, while it serves.
 * Once the carrier has stopped, `failure` says so to the exit of the mode. Nobody else needs to hear
 * it: the same error on stdout, on the protocol stream then, or on stderr for a notice nobody takes,
 * does not end the process, which still has what the run holds to close.
 */
export function reserveMcpStdout(): IProtocolOutput {
  const { stdout, stderr } = streamsFor('protocol');
  const originalWrite = stdout.write;
  let writeFrame = originalWrite;
  let first: NodeJS.ErrnoException | undefined;
  const protocol = new ProtocolWriter({
    highWaterMark: UNREAD_OUTPUT_BYTES,
    write(chunk, encoding, callback) {
      writeFrame.call(stdout, chunk, encoding, (error) => {
        first ??= error ?? undefined;
        callback(error);
      });
    },
  });
  const heardElsewhere = (): void => undefined;
  protocol.on('error', (error) => { first ??= error; });
  stdout.on('error', heardElsewhere);
  stderr.on('error', heardElsewhere);
  const writeNotice = ((...notice: Parameters<typeof stderr.write>) =>
    stderr.write(...notice)) as typeof stdout.write;
  stdout.write = writeNotice;
  return {
    protocol,
    readerIsGone: (error) => saysReaderGone(first) && saysReaderGone(error),
    failure: () => (saysReaderGone(first) ? undefined : first),
    startServing(cliName) {
      stdout.write = originalWrite;
      writeFrame = writeWithoutWaiting(stdout);
      stdout.write = writeNotice;
      stderr.write = writeWithoutWaiting(stderr);
      installCliDiagnostics(cliName, writeErrorLine);
    },
    restore() {
      stdout.write = originalWrite;
      stdout.off('error', heardElsewhere);
      stderr.off('error', heardElsewhere);
    },
  };
}

function sayLeft(surface: string): void {
  const seconds = RUNTIME_SHUTDOWN_TIMEOUT_MS / 1000;
  writeErrorText(`${surface}: left output its client had not read after ${seconds} seconds.\n`);
}

/**
 * Give the client of a protocol mode that failed a while for the answers it is still owed. Whoever
 * started the run says the reason and exits after this.
 */
export async function leaveFailedProtocolMode(
  output: IProtocolOutput,
  surface: string,
  startTimer?: TSessionShutdownTimer,
): Promise<void> {
  await flushed([output.protocol], { startTimer, onLeft: () => sayLeft(surface) });
}

/**
 * Exit a protocol mode whose carrier closed normally, whatever a session it left still runs: a hook's
 * process would otherwise keep this one until it ends. The client gets a while to take what was
 * written for it. Not taking it is the client's choice and no failure; output that was lost for
 * another reason is one.
 */
export async function exitProtocolMode(
  output: IProtocolOutput,
  surface: string,
  startTimer?: TSessionShutdownTimer,
): Promise<never> {
  const { stderr } = streamsFor('flush');
  let noticesLeft = false;
  await flushed([output.protocol, stderr], {
    startTimer,
    onLeft: () => {
      // A line behind notices that nobody took would not be taken either.
      noticesLeft = stderr.writableLength !== 0;
      sayLeft(surface);
    },
  });
  const failure = output.failure();
  if (failure !== undefined) {
    writeErrorText(
      `${surface}: could not hand over its last output: ${reported(failure.message)}\n`,
    );
  }
  return exitAfterFlush(failure === undefined ? 0 : 1, noticesLeft ? [] : [stderr], {
    startTimer,
    onLeft: () => undefined,
    beforeExit: leaveUnreadPipesAtExit,
  });
}
