import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import { SUPERVISED_TRANSPORT_TOKEN_FD } from '@robota-sdk/agent-local-host';

import { parseDesktopComputerUse } from './desktop-computer-use.js';

export interface IDesktopComputerRuntime {
  readonly port: number;
  readonly url: string;
  readonly closed: Promise<void>;
}

/** A separate session owned by the native window. Never operate on the workspace daemon. */
export async function startDesktopComputerUse(options: {
  readonly command: string;
  readonly prefix?: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly args: readonly string[];
  readonly owner: AbortSignal;
  readonly deadline?: AbortSignal;
}): Promise<IDesktopComputerRuntime> {
  const { owner, deadline = AbortSignal.timeout(30_000) } = options;
  owner.throwIfAborted();
  deadline.throwIfAborted();
  parseDesktopComputerUse(options.args, options.args.at(-1) ?? '');
  const token = randomBytes(32).toString('hex');
  const child = spawn(options.command, [...(options.prefix ?? []), ...options.args], {
    cwd: options.cwd,
    env: { ...options.env, PRODUCT_WS_PORT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe', 'ignore', 'pipe'],
  });
  let force: NodeJS.Timeout | undefined;
  const stop = () => {
    if (force) return;
    child.stdin?.end();
    // Allow the runtime and its stdio server to shut down. Never orphan a stalled private host.
    force = setTimeout(() => child.kill('SIGKILL'), 10_000);
  };
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      clearTimeout(force);
      owner.removeEventListener('abort', stop);
      resolve();
    });
  });
  owner.addEventListener('abort', stop, { once: true });
  const pipe = child.stdio[SUPERVISED_TRANSPORT_TOKEN_FD] as NodeJS.WritableStream;
  const failure = new Error('The private Computer Use session could not start.');
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(failure);
      child.once('error', fail);
      child.stdin?.on('error', fail);
      pipe?.on('error', fail);
      child.once('close', fail);
      deadline.addEventListener('abort', fail, { once: true });
      let pending = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        pending += chunk.toString('utf8');
        const lines = pending.split(/\r?\n/u);
        pending = lines.pop() ?? '';
        if (pending.length > 4096) return fail();
        for (const line of lines) {
          const ready = /^Computer Use ready on port ([1-9]\d{0,4})$/u.exec(line);
          if (ready && Number(ready[1]) <= 65_535) resolve(Number(ready[1]));
        }
      });
      pipe?.end(token);
    });
    owner.throwIfAborted();
    return { port, url: `ws://127.0.0.1:${port}/?token=${token}`, closed };
  } catch {
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) stop();
    await closed;
    throw failure;
  }
}
