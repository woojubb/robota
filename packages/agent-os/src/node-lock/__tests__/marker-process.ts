/**
 * A second, real process for the tests that need one: it holds markers as its parent tells it over
 * IPC and answers each message. Run as a program it serves; imported, it starts one.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createProcessMarkers, createProcessScopedDirectory } from '../index.js';

import type { ChildProcess } from 'node:child_process';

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
  | { readonly op: 'spawn' };

export interface IMarkerReply {
  readonly status?: string;
  readonly holds?: boolean;
  readonly pid?: number;
  readonly path?: string;
}

export interface IMarkerProcess {
  readonly pid: number;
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
  return {
    pid: child.pid as number,
    request: async (command) => {
      const answer = reply();
      child.send(command);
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

function serve(): void {
  let handle: IProcessMarkerHandle | undefined;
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
    }
  });
  answer({ status: 'ready' });
  setInterval(() => {}, 1_000);
}

if (process.env[SERVE] === '1') serve();
