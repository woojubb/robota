import { spawn } from '@homebridge/node-pty-prebuilt-multiarch';
import { stripVTControlCharacters } from 'node:util';

import { onTestFinished } from 'vitest';

const plain = (raw: string): string => stripVTControlCharacters(raw).replace(/\r/gu, '');
/** Without any white space: the composer wraps and indents what it shows. */
const unspaced = (text: string): string => text.replace(/\s/gu, '');

/**
 * One process on a pseudo-terminal, read as the text a person would see. A wait follows what the
 * process shows and ends when the process does; only the test's own limit bounds it.
 */
export class TestTerminal {
  readonly pty: ReturnType<typeof spawn>;
  private output = '';
  private mark = 0;
  exited: { exitCode: number; signal?: number } | undefined;
  private readonly ended: Promise<void>;
  private readonly watchers = new Set<() => void>();

  constructor(
    command: string,
    args: readonly string[],
    env: Record<string, string>,
    cwd: string,
    private readonly redact = (text: string): string => text,
  ) {
    this.pty = spawn(command, [...args], { cwd, env, cols: 120, rows: 40 });
    this.pty.onData((chunk) => {
      this.output += chunk;
      for (const watcher of this.watchers) watcher();
    });
    this.ended = new Promise((resolve) => {
      // The exit event follows the last output.
      this.pty.onExit((event) => {
        this.exited = event;
        resolve();
      });
    });
    onTestFinished(() => {
      if (this.exited !== undefined) return;
      // A wait still open now never got what it waited for: show what there was instead.
      if (this.watchers.size > 0) process.stderr.write(`still waiting; shown:\n${this.tail()}\n`);
      this.kill();
    });
  }

  get pid(): number {
    return this.pty.pid;
  }

  /**
   * Ends the process at once, unless it has ended. A Windows pseudo-terminal passes no signal on, so
   * the process is ended by its id, which is gone a moment before the terminal tells its exit.
   */
  kill(): void {
    if (this.exited !== undefined) return;
    try {
      process.kill(this.pid, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }

  /** Everything shown since the last wait matched, as text. */
  fresh(): string {
    return plain(this.output.slice(this.mark));
  }

  all(): string {
    return plain(this.output);
  }

  captured(value: string): boolean {
    return this.output.includes(value) || this.all().includes(value);
  }

  diagnosticTail(length: number): string {
    return this.redact(this.all()).slice(-length);
  }

  private tail(): string {
    return this.diagnosticTail(1500);
  }

  /** `event`, unless the process ends before it. */
  async during<T>(event: Promise<T>, what: string): Promise<T> {
    return Promise.race([
      event,
      this.ended.then(() => {
        const { exitCode, signal } = this.exited!;
        throw new Error(
          `the process ended (code ${exitCode}, signal ${signal}) before ${what}; shown:\n${this.tail()}`,
        );
      }),
    ]);
  }

  private async shows(done: () => boolean, what: string): Promise<void> {
    let watcher = (): void => undefined;
    const shown = new Promise<void>((resolve) => {
      watcher = () => {
        if (done()) resolve();
      };
      this.watchers.add(watcher);
      watcher();
    });
    try {
      await this.during(shown, what);
    } finally {
      this.watchers.delete(watcher);
    }
  }

  async waitFor(pattern: RegExp): Promise<string> {
    await this.shows(() => pattern.test(this.fresh()), String(pattern));
    const matched = this.fresh();
    this.mark = this.output.length;
    return this.redact(matched);
  }

  /**
   * Types `text` and presses Enter once the composer shows it. Text and Enter that reach the
   * composer in one read are a paste, not a submit.
   */
  async type(text: string): Promise<void> {
    const from = this.output.length;
    const composed = unspaced(`> ${text}`);
    this.pty.write(text);
    // What later waits look through is left as it is.
    await this.shows(
      () => unspaced(plain(this.output.slice(from))).includes(composed),
      `the composer showed ${JSON.stringify(text)}`,
    );
    this.pty.write('\r');
  }

  /** The end of the process. */
  async exit(): Promise<void> {
    await this.ended;
  }
}
