import { once } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

import { onTestFinished, vi } from 'vitest';

import { unlessEnded } from './unless-ended.js';

/** Hold a diagnostic on stderr. Its empty flush marker is delivered with it when the test releases it. */
export function holdDiagnostic(): Promise<() => void> {
  return new Promise((resolve) => {
    const stderr = new Writable({
      write(line, _encoding, done) {
        if (line.length === 0) done();
        else resolve(done);
      },
    });
    const spy = vi.spyOn(process, 'stderr', 'get').mockReturnValue(stderr as typeof process.stderr);
    onTestFinished(() => spy.mockRestore());
  });
}

/** A way a person, or what stdin is connected to, can leave a question without an answer, and where. */
export type TWithoutAnAnswer = readonly [
  how: string,
  leave: (terminal: HeldTerminal) => void,
  options: IHeldTerminalOptions,
];

export const WITHOUT_AN_ANSWER: readonly TWithoutAnAnswer[] = [
  ['Ctrl-C where the line can be edited', (terminal) => terminal.types('\u0003'), { tty: true }],
  ['Ctrl-D where the line can be edited', (terminal) => terminal.types('\u0004'), { tty: true }],
  ['Ctrl-C with the output in a pipe', (terminal) => terminal.interrupts(), {}],
  ['the end of the input', (terminal) => terminal.ends(), {}],
  ['a yes without Enter at the end of the input', (terminal) => terminal.ends('yes'), {}],
  ['an input that closes without an end', (terminal) => terminal.input.destroy(), {}],
];

export interface IHeldTerminalOptions {
  /** Whether both ends are a terminal, on which a line can be edited, or which of them; none without it. */
  readonly tty?: boolean | readonly TStandardStream[];
}

type TOutput = 'stdout' | 'stderr';
type TStandardStream = 'stdin' | TOutput;

/**
 * The stdin, stdout and stderr of this process for one test, which says when a key comes. A question
 * that no case answers leaves the test waiting and nothing else: what ends the process is not reached.
 */
export class HeldTerminal {
  readonly input: PassThrough;
  private readonly outputs: Readonly<Record<TOutput, Writable>>;
  private readonly written = { stdout: '', stderr: '' };
  /** The streams whose reader is gone. */
  private unread: readonly TOutput[] = [];
  /** For each of them that was written to since, what fails the write that waits for `failsWrites`. */
  private readonly refusals = new Map<TOutput, (reason: Error) => void>();
  private readonly watchers = new Set<() => void>();
  /** Keeps a signal that no question listens for from the listeners that would end this process. */
  private readonly guard = (): void => undefined;

  constructor({ tty = false }: IHeldTerminalOptions = {}) {
    const isTty = (name: TStandardStream): boolean =>
      tty === true ? true : tty && tty.includes(name);
    const terminal = { isTTY: true, isRaw: false, setRawMode: () => this.input };
    this.input = Object.assign(new PassThrough(), isTty('stdin') ? terminal : {});
    const output = (name: TOutput): Writable =>
      Object.assign(
        new Writable({
          decodeStrings: false,
          write: (text: string, _encoding, taken) => {
            if (this.unread.includes(name)) return void this.refusals.set(name, taken);
            this.written[name] += text;
            for (const watcher of [...this.watchers]) watcher();
            taken();
          },
        }),
        // It has no width, so what is shown does not follow how long a path of the machine is.
        isTty(name) ? { isTTY: true } : {},
      );
    this.outputs = { stdout: output('stdout'), stderr: output('stderr') };
    const spies = [
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(this.input as never),
      vi.spyOn(process, 'stdout', 'get').mockReturnValue(this.outputs.stdout as never),
      vi.spyOn(process, 'stderr', 'get').mockReturnValue(this.outputs.stderr as never),
    ];
    process.on('SIGINT', this.guard);
    onTestFinished(() => {
      process.off('SIGINT', this.guard);
      for (const spy of spies) spy.mockRestore();
    });
  }

  /** What was written to a stream so far, as the text a person reads. */
  shown(name: TOutput): string {
    return stripVTControlCharacters(this.written[name]);
  }

  /** Settles once `text` stands on one of the streams; refused when `run` ends before it does. */
  async shows(text: string, run: Promise<unknown>): Promise<void> {
    let watcher = (): void => undefined;
    const there = new Promise<void>((resolve) => {
      watcher = () => {
        if (this.shown('stdout').includes(text) || this.shown('stderr').includes(text)) resolve();
      };
      this.watchers.add(watcher);
      watcher();
    });
    try {
      await unlessEnded(there, run);
    } finally {
      this.watchers.delete(watcher);
    }
  }

  types(keys: string): void {
    this.input.write(keys);
  }

  /** The end of the input, right after what stands `before` it. */
  ends(before = ''): void {
    this.input.end(before);
  }

  /** Ctrl-C as a terminal sends it to a process that reads whole lines. */
  interrupts(): void {
    process.emit('SIGINT');
  }

  /** The readers of `streams` go: what is written there from now on waits for `failsWrites`. */
  losesReaders(streams: readonly TOutput[]): void {
    this.unread = streams;
  }

  /** Settles once `run` reads the input, for a question that stands where nobody sees it. */
  async isRead(run: Promise<unknown>): Promise<void> {
    await unlessEnded(once(this.input, 'resume'), run);
  }

  /** The same Ctrl-C in a pipeline: it ends the readers of stdout and stderr too. */
  interruptsThePipeline(): void {
    this.losesReaders(['stdout', 'stderr']);
    this.interrupts();
  }

  /**
   * Fails the writes made since the readers went, as a pipe does: later than the write, on the stream.
   * Settles with the reason of each stream that failed, once it is over; refused when one was uncaught.
   */
  async failsWrites(): Promise<Partial<Record<TOutput, unknown>>> {
    const failed: Partial<Record<TOutput, unknown>> = {};
    let uncaught = (_error: Error): void => undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        uncaught = reject;
        process.on('uncaughtException', uncaught);
        const closed = [...this.refusals].map(async ([name, refuse]) => {
          const stream = this.outputs[name];
          refuse(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
          await new Promise((close) => stream.once('close', close));
          failed[name] = (stream.errored as NodeJS.ErrnoException).code;
        });
        void Promise.all(closed).then(() => resolve(), reject);
      });
    } finally {
      process.off('uncaughtException', uncaught);
    }
    return failed;
  }

  /** What a question that is over still listens for, which is nothing. */
  followed(): string[] {
    const events = ['keypress', 'end', 'close', 'error'].filter(
      (event) => this.input.listenerCount(event) > 0,
    );
    return process.listeners('SIGINT').at(-1) === this.guard ? events : [...events, 'SIGINT'];
  }
}
