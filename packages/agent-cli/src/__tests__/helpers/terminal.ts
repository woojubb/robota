import { spawn } from '@homebridge/node-pty-prebuilt-multiarch';
import { stripVTControlCharacters } from 'node:util';

/** One process on a pseudo-terminal, read as the text a person would see. */
export class TestTerminal {
  readonly pty: ReturnType<typeof spawn>;
  private output = '';
  private mark = 0;
  exited: { exitCode: number; signal?: number } | undefined;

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
    });
    this.pty.onExit((event) => {
      this.exited = event;
    });
  }

  get pid(): number {
    return this.pty.pid;
  }

  /** Everything shown since the last wait matched, as text. */
  fresh(): string {
    return stripVTControlCharacters(this.output.slice(this.mark)).replace(/\r/gu, '');
  }

  all(): string {
    return stripVTControlCharacters(this.output).replace(/\r/gu, '');
  }

  captured(value: string): boolean {
    return this.output.includes(value) || this.all().includes(value);
  }

  diagnosticTail(length: number): string {
    return this.redact(this.all()).slice(-length);
  }

  async waitFor(pattern: RegExp, timeoutMs = 60_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (!pattern.test(this.fresh())) {
      if (this.exited !== undefined || Date.now() > deadline) {
        throw new Error(`no ${String(pattern)} in time; shown:\n${this.diagnosticTail(1500)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const matched = this.fresh();
    this.mark = this.output.length;
    return this.redact(matched);
  }

  /** Types `text` and presses Enter a moment later, so the composer reads typing and a submit. */
  async type(text: string): Promise<void> {
    this.pty.write(text);
    await new Promise((resolve) => setTimeout(resolve, 400));
    this.pty.write('\r');
  }

  async exit(): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (this.exited === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.exited === undefined) this.pty.kill();
  }
}
