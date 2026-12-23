/**
 * A second, real process for the tests that need one: it holds markers as its parent tells it over
 * IPC and answers each message. Run as a program it serves; imported, it starts one.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createProcessMarkers, createProcessScopedDirectory } from '../index.js';
import { openLockFile } from '../host-lock-file.js';
import { publishMarker } from '../marker-file.js';

import type { ChildProcess } from 'node:child_process';

import type { ILockFile } from '../lock-file.js';
import type { IProcessMarkerHandle } from '../process-marker-types.js';

export type TMarkerCommand =
  | {
      readonly op: 'acquire';
      readonly directory: string;
      readonly name: string;
      readonly leaseDigest?: string;
    }
  | {
      readonly op: 'join';
      readonly directory: string;
      readonly name: string;
      readonly nonce: string;
    }
  | { readonly op: 'release' }
  /** Creates a process-scoped folder of its own under `parent`, and answers with its path. */
  | { readonly op: 'scope'; readonly parent: string; readonly prefix: string }
  | { readonly op: 'holds' }
  /** Starts a process of its own that outlives it, and answers with that process's pid. */
  | { readonly op: 'spawn' }
  /** Takes the exclusive lock of the file at `path` and keeps it, as a removal in progress does. */
  | { readonly op: 'seize'; readonly path: string }
  /** After `afterMs`: removes the seized marker, publishes its own at the path, and lets the old file go. */
  | { readonly op: 'replace'; readonly path: string; readonly afterMs: number }
  /**
   * Keeps the name at `path` held without a gap while the file under it is another every `everyMs`:
   * `files` held markers of this process, each moved over the one before. The last one stays.
   */
  | {
      readonly op: 'relay';
      readonly path: string;
      readonly files: number;
      readonly everyMs: number;
    }
  /**
   * Takes `name`, holds it for `holdMs` and releases it, again and again from `from` until `until`
   * (both in epoch milliseconds), and answers with how often it held and what each refusal said.
   */
  | {
      readonly op: 'churn';
      readonly directory: string;
      readonly name: string;
      readonly from: number;
      readonly until: number;
      readonly holdMs: number;
    };

export interface IMarkerReply {
  readonly status?: string;
  readonly holds?: boolean;
  readonly pid?: number;
  readonly path?: string;
  readonly published?: boolean;
  /** How often a churn held the name. */
  readonly taken?: number;
  /** How many refusals of a churn named each liveness. */
  readonly refused?: Readonly<Record<string, number>>;
}

export interface IMarkerProcess {
  readonly pid: number;
  /** Sends a command without waiting for its answer. */
  send(command: TMarkerCommand): void;
  /** The next answer. */
  reply(): Promise<IMarkerReply>;
  request(command: TMarkerCommand): Promise<IMarkerReply>;
  /** Ends the process as a crash does, and waits until it is gone. */
  kill(): Promise<void>;
}

const TIMEOUT_MS = 15_000;
/** Set for the process that serves; the test that imports this file starts it. */
const SERVE = 'AGENT_OS_MARKER_PROCESS';

export async function startMarkerProcess(): Promise<IMarkerProcess> {
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', tsx, '--conditions=source', fileURLToPath(import.meta.url)],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: { ...process.env, [SERVE]: '1' } },
  );
  const reply = async (): Promise<IMarkerReply> =>
    (await once(child, 'message', { signal: AbortSignal.timeout(TIMEOUT_MS) }))[0] as IMarkerReply;
  await reply();
  const send = (command: TMarkerCommand): void => void child.send(command);
  return {
    pid: child.pid as number,
    send,
    reply,
    request: async (command) => {
      const answer = reply();
      send(command);
      return answer;
    },
    kill: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(TIMEOUT_MS) });
      child.kill('SIGKILL');
      await exited;
    },
  };
}

function pauseSync(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function serve(): void {
  let handle: IProcessMarkerHandle | undefined;
  let seized: ILockFile | undefined;
  const answer = (reply: IMarkerReply): void => void process.send?.(reply);
  process.on('message', (command: TMarkerCommand) => {
    switch (command.op) {
      case 'acquire': {
        const { leaseDigest } = command;
        const result = createProcessMarkers(command.directory).acquire(
          command.name,
          leaseDigest === undefined ? {} : { leaseDigest },
        );
        if (result.status === 'acquired') handle = result.handle;
        return answer({ status: result.status });
      }
      case 'join': {
        const result = createProcessMarkers(command.directory).join(command.name, command.nonce);
        if (result.status === 'acquired') handle = result.handle;
        return answer({ status: result.status });
      }
      case 'release':
        handle?.release();
        return answer({});
      case 'scope':
        return answer({ path: createProcessScopedDirectory(command.parent, command.prefix).path });
      case 'holds':
        return answer({ holds: handle?.holds() === true });
      case 'spawn': {
        const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
          stdio: 'ignore',
          detached: true,
        });
        sleeper.unref();
        return answer({ pid: sleeper.pid as number });
      }
      case 'seize': {
        const file = openLockFile(command.path);
        if (typeof file === 'string') return answer({ status: file });
        if (!file.tryLock('exclusive')) return answer({ status: 'refused' });
        seized = file;
        return answer({ status: 'seized' });
      }
      case 'replace':
        setTimeout(() => {
          unlinkSync(command.path);
          handle = publishMarker(command.path);
          seized?.close();
          answer({ published: handle !== undefined });
        }, command.afterMs);
        return;
      case 'relay': {
        const waiting = Array.from({ length: command.files }, (_unused, index) => {
          const beside = `${command.path}.${index}.next`;
          writeFileSync(beside, JSON.stringify({ pid: process.pid, device: 'any' }));
          const file = openLockFile(beside);
          if (typeof file === 'string' || !file.tryLock('shared')) {
            throw new Error('A marker to relay could not be held.');
          }
          return { beside, file };
        });
        let standing: ILockFile | undefined;
        const moveNext = (): void => {
          const next = waiting.shift();
          if (next === undefined) return;
          renameSync(next.beside, command.path);
          standing?.close();
          standing = next.file;
        };
        moveNext();
        answer({ status: 'relaying' });
        setTimeout(() => {
          while (waiting.length > 0) {
            pauseSync(command.everyMs);
            moveNext();
          }
        }, 0);
        return;
      }
      case 'churn': {
        const markers = createProcessMarkers(command.directory);
        const refused: Record<string, number> = {};
        let taken = 0;
        pauseSync(command.from - Date.now());
        while (Date.now() < command.until) {
          const result = markers.acquire(command.name);
          if (result.status === 'acquired') {
            taken += 1;
            pauseSync(command.holdMs);
            result.handle.release();
          } else {
            const { liveness } = result.holder;
            refused[liveness] = (refused[liveness] ?? 0) + 1;
          }
        }
        return answer({ taken, refused });
      }
    }
  });
  answer({ status: 'ready' });
  setInterval(() => {}, 1_000);
}

if (process.env[SERVE] === '1') serve();
