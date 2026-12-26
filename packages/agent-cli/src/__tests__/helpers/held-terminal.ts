import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

import { onTestFinished, vi } from 'vitest';

import { unlessEnded } from './unless-ended.js';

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
];

export interface IHeldTerminalOptions {
  /** Whether both ends are a terminal, on which a line can be edited, or which of them; none without it. */
  readonly tty?: boolean | readonly TStandardStream[];
}

type TStandardStream = 'stdin' | 'stdout' | 'stderr';

/**
 * The stdin, stdout and stderr of this process for one test, which says when a key comes. A question
 * that no case answers leaves the test waiting and nothing else: what ends the process is not reached.
 */
export class HeldTerminal {
  readonly input: PassThrough;
  private readonly written = { stdout: '', stderr: '' };
  private readonly watchers = new Set<() => void>();
  /** Keeps a signal that no question listens for from the listeners that would end this process. */
  private readonly guard = (): void => undefined;

  constructor({ tty = false }: IHeldTerminalOptions = {}) {
    const isTty = (name: TStandardStream): boolean =>
      tty === true ? true : tty && tty.includes(name);
    const terminal = { isTTY: true, isRaw: false, setRawMode: () => this.input };
    this.input = Object.assign(new PassThrough(), isTty('stdin') ? terminal : {});
    const output = (name: 'stdout' | 'stderr'): Writable =>
      Object.assign(
        new Writable({
          decodeStrings: false,
          write: (text: string, _encoding, taken) => {
            this.written[name] += text;
            for (const watcher of [...this.watchers]) watcher();
            taken();
          },
        }),
        // It has no width, so what is shown does not follow how long a path of the machine is.
        isTty(name) ? { isTTY: true } : {},
      );
    const spies = [
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(this.input as never),
      vi.spyOn(process, 'stdout', 'get').mockReturnValue(output('stdout') as never),
      vi.spyOn(process, 'stderr', 'get').mockReturnValue(output('stderr') as never),
    ];
    process.on('SIGINT', this.guard);
    onTestFinished(() => {
      process.off('SIGINT', this.guard);
      for (const spy of spies) spy.mockRestore();
    });
  }

  /** What was written to a stream so far, as the text a person reads. */
  shown(name: 'stdout' | 'stderr'): string {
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

  ends(): void {
    this.input.end();
  }

  /** Ctrl-C as a terminal sends it to a process that reads whole lines. */
  interrupts(): void {
    process.emit('SIGINT');
  }

  /** What a question that is over still listens for, which is nothing. */
  followed(): string[] {
    const events = ['keypress', 'end', 'error'].filter(
      (event) => this.input.listenerCount(event) > 0,
    );
    return process.listeners('SIGINT').at(-1) === this.guard ? events : [...events, 'SIGINT'];
  }
}
