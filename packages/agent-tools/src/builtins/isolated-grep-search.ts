import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';

import { endWithProcess, signalChildGroup, withChildSession } from '@robota-sdk/agent-core/node';

import { searchFile } from './grep-search.js';

type TMode = 'files_with_matches' | 'content' | 'count';
type TRequest = {
  id: number;
  content: string;
  filePath: string;
  pattern: string;
  contextLines: number;
  outputMode: TMode;
};
type TResponse = { id: number; matches?: string[]; error?: string };

/** Where the deadline of a search runs, injectable so that a test decides when it passes. */
export interface IGrepTimers {
  setTimer(callback: () => void, delayMs: number): { clear(): void };
}

export interface IGrepDeadlineOptions {
  /**
   * Milliseconds one search may spend reading and matching files before its worker is ended and it
   * fails with a timeout, from 1 to 2147483647. Listing the files comes before it and is not
   * counted. Default: 2000.
   */
  deadlineMs?: number;
  timers?: IGrepTimers;
}

const DEFAULT_DEADLINE_MS = 2000;

const GLOBAL_TIMERS: IGrepTimers = {
  setTimer(callback, delayMs) {
    const timer = setTimeout(callback, delayMs);
    return { clear: () => clearTimeout(timer) };
  },
};

interface IGrepWorker {
  on(event: 'message', listener: (message: TResponse) => void): this;
  on(event: 'error', listener: () => void): this;
  once(event: 'exit', listener: () => void): this;
  postMessage(request: TRequest): void;
  terminate(): Promise<unknown>;
}

const BOOTSTRAP = `
const { parentPort } = require('node:worker_threads');
const searchFile = ${searchFile.toString()};
let outputBytes = 0;
parentPort.on('message', (request) => {
  try {
    const regex = new RegExp(request.pattern);
    const matches = searchFile(request.content, request.filePath, regex, request.contextLines, request.outputMode, 4 * 1024 * 1024);
    let bytes = 0;
    for (const match of matches) { bytes += Buffer.byteLength(match, 'utf8') + 1; if (outputBytes + bytes > 4 * 1024 * 1024) throw new Error('byte limit'); }
    outputBytes += bytes;
    parentPort.postMessage({ id: request.id, matches });
  } catch (error) { parentPort.postMessage({ id: request.id, error: error?.message === 'byte limit' ? 'Grep search exceeded its byte limit' : 'Invalid grep regex execution' }); }
});
`;

/**
 * Where the child process of Bun starts. A plain Bun follows the `bunfig.toml` and the `.env` of its working
 * directory and runs the code the first one names. No temporary directory will do, not even one made for the
 * child: a command the sandbox confines may write them all, as this account. Neither another account nor such a
 * command can add a file to these, and no project lives there.
 */
export const GREP_PROCESS_DIRECTORY =
  process.platform === 'win32' ? (process.env.SystemRoot ?? 'C:\\Windows') : '/dev';

// Bun cannot use Node's eval Worker consistently; keep the same pure operation in a child process.
class GrepProcessWorker extends EventEmitter implements IGrepWorker {
  private readonly child = endWithProcess(
    spawn(
      process.execPath,
      [
        '-e',
        `
const searchFile = ${searchFile.toString()};
const readline = require('node:readline');
let outputBytes = 0;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  try {
    const regex = new RegExp(request.pattern);
    const matches = searchFile(request.content, request.filePath, regex, request.contextLines, request.outputMode, 4 * 1024 * 1024);
    let bytes = 0;
    for (const match of matches) { bytes += Buffer.byteLength(match, 'utf8') + 1; if (outputBytes + bytes > 4 * 1024 * 1024) throw new Error('byte limit'); }
    outputBytes += bytes;
    process.stdout.write(JSON.stringify({ id: request.id, matches }) + String.fromCharCode(10));
  } catch (error) { process.stdout.write(JSON.stringify({ id: request.id, error: error?.message === 'byte limit' ? 'Grep search exceeded its byte limit' : 'Invalid grep regex execution' }) + String.fromCharCode(10)); }
});
`,
      ],
      withChildSession({
        env: {
          BUN_BE_BUN: '1',
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        cwd: GREP_PROCESS_DIRECTORY,
        stdio: 'pipe',
      }),
    ),
  );
  private readonly closed: Promise<void>;
  private resolveClosed?: () => void;
  private exited = false;
  private terminating = false;
  public constructor() {
    super();
    let pending = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      pending += chunk;
      if (Buffer.byteLength(pending, 'utf8') > 24 * 1024 * 1024 + 1024) {
        this.emit('error');
        return;
      }
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        try {
          this.emit('message', JSON.parse(line));
        } catch {
          this.emit('error');
        }
      }
    });
    this.child.stderr.resume();
    this.child.on('error', () => this.emit('error'));
    this.child.stdin.on('error', () => this.emit('error'));
    this.closed = new Promise<void>((resolve) => {
      this.resolveClosed = resolve;
    });
    this.child.once('close', () => this.settle());
    this.child.once('exit', () => {
      this.exited = true;
      if (this.terminating) this.settleExited();
    });
  }
  private settle(): void {
    const resolve = this.resolveClosed;
    if (!resolve) return;
    this.resolveClosed = undefined;
    resolve();
    this.emit('exit');
  }
  private settleExited(): void {
    if (!this.resolveClosed) return;
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.settle();
  }
  public postMessage(request: TRequest): void {
    this.child.stdin.write(JSON.stringify(request) + '\n');
  }
  public async terminate(): Promise<void> {
    this.terminating = true;
    if (this.exited || this.child.exitCode !== null || this.child.signalCode !== null) {
      this.settleExited();
    } else {
      try {
        signalChildGroup(this.child, 'SIGKILL');
      } catch {
        // A refused signal is not proof that the child has exited.
      }
    }
    await this.closed;
  }
}

/** One worker per grep invocation; a deadline or abort terminates it before a pending match is rejected. */
export class IsolatedGrepSearch {
  private readonly worker: IGrepWorker = process.versions.bun
    ? new GrepProcessWorker()
    : new Worker(BOOTSTRAP, {
        eval: true,
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
      });
  private readonly pending = new Map<
    number,
    { resolve: (matches: string[]) => void; reject: (error: Error) => void }
  >();
  private nextId = 0;
  private readonly ending = new AbortController();
  /**
   * Aborted, with the reason, the moment the search is over: its deadline passed, its caller cancelled,
   * its worker failed, or it was stopped. Whatever still works for the search ends on it.
   */
  public readonly over: AbortSignal = this.ending.signal;
  private termination?: Promise<void>;
  private readonly deadline: { clear(): void };
  private readonly abort = (): void => {
    void this.stop(new Error('Grep search cancelled'));
  };
  public constructor(
    private readonly pattern: string,
    private readonly signal?: AbortSignal,
    { deadlineMs = DEFAULT_DEADLINE_MS, timers = GLOBAL_TIMERS }: IGrepDeadlineOptions = {},
  ) {
    this.worker.on('message', (message) => {
      const pending = this.pending.get(message.id);
      if (!pending || this.over.aborted) return;
      this.pending.delete(message.id);
      if (Array.isArray(message.matches) && message.matches.every((m) => typeof m === 'string'))
        pending.resolve(message.matches);
      else pending.reject(new Error(message.error ?? 'Invalid grep worker response'));
    });
    this.worker.on('error', () => {
      if (!this.over.aborted) void this.stop(new Error('Grep search worker failed'));
    });
    this.worker.once('exit', () => {
      if (!this.over.aborted) void this.stop(new Error('Grep search worker exited'));
    });
    this.deadline = timers.setTimer(() => {
      void this.stop(new Error('Grep search timed out'));
    }, deadlineMs);
    signal?.addEventListener('abort', this.abort, { once: true });
    if (signal?.aborted) this.abort();
  }
  public search(
    content: string,
    filePath: string,
    contextLines: number,
    outputMode: TMode,
  ): Promise<string[]> {
    if (this.over.aborted) return Promise.reject(this.over.reason as Error);
    const id = this.nextId++;
    return new Promise<string[]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({
          id,
          content,
          filePath,
          pattern: this.pattern,
          contextLines,
          outputMode,
        });
      } catch {
        void this.stop(new Error('Grep search worker failed'));
      }
    });
  }
  /** The first call ends the search, for its reason; every call resolves once the worker has ended. */
  public async stop(error = new Error('Grep search stopped')): Promise<void> {
    if (this.termination) return this.termination;
    this.ending.abort(error);
    this.deadline.clear();
    this.signal?.removeEventListener('abort', this.abort);
    this.termination = (async () => {
      try {
        await this.worker.terminate();
      } catch {
        /* process is already exiting */
      }
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    })();
    return this.termination;
  }
}
