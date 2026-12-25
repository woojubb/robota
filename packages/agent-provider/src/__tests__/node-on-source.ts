import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { onTestFinished } from 'vitest';

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export interface INodeOutcome {
  /** The exit code, the signal that ended the process, or why it could not be started. */
  readonly status: number | string | null | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs Node in this package's directory and answers when the process has ended. Workspace packages
 * resolve to their source, so no earlier build decides the result. A test that ends first takes the
 * process with it.
 */
export function nodeOnSource(args: readonly string[]): Promise<INodeOutcome> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ['--conditions=source', '--import', 'tsx', ...args],
      { cwd: PACKAGE_ROOT },
      (error, stdout, stderr) =>
        resolve({ status: error ? (error.code ?? error.signal) : 0, stdout, stderr }),
    );
    onTestFinished(() => void child.kill('SIGKILL'));
  });
}
