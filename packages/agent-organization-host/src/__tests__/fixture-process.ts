import { fork } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const running = new Set<{ kill(): Promise<void> }>();

/** Starts a fixture beside this file. It imports the package's source, as the test that starts it does. */
export async function fixtureProcess<TMessage extends { readonly kind: string }>(
  script: string,
  directory: string,
) {
  const child = fork(fileURLToPath(new URL(script, import.meta.url)), [], {
    cwd: mkdtempSync(join(directory, 'process-')),
    env: {},
    execArgv: ['--import', loader],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (text: string) => {
    stderr += text;
  });
  // `close` follows everything the process sent or wrote, and the end of what it started.
  const closed = new Promise<Error | undefined>((resolve) => {
    child.once('error', resolve);
    child.once('close', (code, signal) =>
      resolve(code === 0 ? undefined : new Error(`${script} ended: ${signal ?? code}\n${stderr}`)),
    );
  });
  const fixture = {
    send(message: object): void {
      // A process that has ended is reported by the wait for its answer.
      child.send(message, () => {});
    },
    /** The next message of this kind, or at once the end of the process with what it wrote. */
    async next(kind: string): Promise<TMessage> {
      let receive!: (message: unknown) => void;
      const message = new Promise<TMessage>((resolve) => {
        receive = (value) => {
          if ((value as TMessage).kind === kind) resolve(value as TMessage);
        };
      });
      child.on('message', receive);
      try {
        return await Promise.race([
          message,
          closed.then((error): never => {
            throw error ?? new Error(`${script} ended before it sent ${kind}`);
          }),
        ]);
      } finally {
        child.off('message', receive);
      }
    },
    ask(message: object, kind: string): Promise<TMessage> {
      const answer = fixture.next(kind);
      fixture.send(message);
      return answer;
    },
    /** Lets it finish what it does on `stop`. */
    async stop(): Promise<void> {
      fixture.send({ kind: 'stop' });
      const error = await closed;
      if (error !== undefined) throw error;
    },
    async kill(): Promise<void> {
      child.kill('SIGKILL');
      await closed;
    },
  };
  running.add(fixture);
  void closed.then(() => running.delete(fixture));
  await fixture.next('ready');
  return fixture;
}

export async function killFixtureProcesses(): Promise<void> {
  await Promise.all([...running].map((fixture) => fixture.kill()));
}
