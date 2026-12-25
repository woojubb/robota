/**
 * Signals a real process with SIGUSR1 and reads what that did. Nothing waits for a while to pass:
 * the process says how it holds the signal, says when a held signal reached it, answers with what
 * its inspector serves and exits, and only then is everything it printed read.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

/**
 * Source for an ES module stand-in process. It prints `inspector-signal <how it holds the signal>`
 * and, asked anything on stdin, prints `url <what its inspector serves>` and exits. Only a process
 * that already listens for the signal is observed, because a listener added here would hold it.
 */
export const INSPECTOR_REPORT = `import inspector from 'node:inspector';
const listening = process.listenerCount('SIGUSR1') > 0;
if (listening) process.on('SIGUSR1', () => process.stdout.write('signalled\\n'));
process.stdin.setEncoding('utf8').once('data', () => {
  process.stdout.write('url ' + (inspector.url() ?? 'none') + '\\n', () => process.exit(0));
});
process.stdout.write('inspector-signal ' + (listening ? 'listener' : process.execArgv.includes('--disable-sigusr1') ? 'disabled' : 'open') + '\\n');
`;

export interface ISignalOutcome {
  /** What keeps the signal from opening an inspector; `open` when nothing does. */
  readonly heldBy: string;
  /** What the process's own inspector serves after the signal, `none` when it serves nothing. */
  readonly inspectorUrl: string;
  /** Whether anything it printed, up to its end, announced an inspector. */
  readonly announced: boolean;
}

/**
 * Sends SIGUSR1 to a just-spawned process running {@link INSPECTOR_REPORT}, once it has reported.
 * `beforeSignal` looks at the process while it is certainly still running.
 */
export function signalOnceReady(
  child: ChildProcessWithoutNullStreams,
  beforeSignal: (pid: number) => void = () => undefined,
): Promise<ISignalOutcome> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let heldBy: string | undefined;
    let asked = false;
    const ask = (): void => {
      if (asked) return;
      asked = true;
      child.stdin.write('url\n');
    };
    // A process the signal ended reads nothing; its outcome says so.
    child.stdin.on('error', () => undefined);
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      const report = /^inspector-signal (\S+)$/mu.exec(stdout);
      if (heldBy === undefined && report !== null && child.pid !== undefined) {
        heldBy = report[1] ?? '';
        beforeSignal(child.pid);
        process.kill(child.pid, 'SIGUSR1');
        // Without a listener nothing in the process can tell that the signal arrived.
        if (heldBy !== 'listener') ask();
      }
      if (/^signalled$/mu.test(stdout)) ask();
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (heldBy === undefined) {
        reject(new Error(`process exited with ${code ?? signal} before it was ready: ${stderr}`));
        return;
      }
      resolve({
        heldBy,
        inspectorUrl: /^url (\S+)$/mu.exec(stdout)?.[1] ?? `no answer, ended by ${code ?? signal}`,
        announced: stderr.includes('Debugger listening'),
      });
    });
  });
}
