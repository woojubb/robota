/** Where a test's supervised runtimes register, short enough that no runner's temporary directory decides the test. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { canonicalDirectory } from './canonical-directory.js';
import { controlSocketPath } from './supervised-control-carrier.js';

export interface ISupervisedTestRoot {
  /** A private directory for whatever else the test keeps on disk. */
  readonly scratch: string;
  /** The supervised directory inside it, which does not exist yet. */
  readonly root: string;
  remove(): void;
}

/** Every id gives a socket path of the same length. */
const ANY_ID = '00000000-0000-4000-8000-000000000000';

/**
 * A control socket's path has a fixed budget, and a runner's temporary directory may use it up. So
 * the root lives under `/tmp` (Windows names a pipe, which has no such budget), and a base that
 * still leaves no room is reported as that instead of as a failure of the runtime under test.
 */
export function createSupervisedTestRoot(): ISupervisedTestRoot {
  const base = process.platform === 'win32' ? tmpdir() : '/tmp';
  const scratch = canonicalDirectory(mkdtempSync(join(base, 'supervised-')));
  const remove = (): void => rmSync(scratch, { recursive: true, force: true });
  const root = join(scratch, 'supervised');
  try {
    controlSocketPath(root, ANY_ID);
  } catch (error) {
    remove();
    throw new Error(`The test's supervised root ${root} leaves no room for a control socket.`, {
      cause: error,
    });
  }
  return { scratch, root, remove };
}
