/**
 * What a test can build on this host. A test whose fixture needs one of these is skipped where the
 * host refuses it, which its title says, instead of passing on a fixture that is not there. Only the
 * host's refusal answers no; any other error says nothing about the host and is thrown.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function inScratch(probe: (directory: string) => boolean): boolean {
  const directory = mkdtempSync(join(tmpdir(), 'host-capability-'));
  try {
    return probe(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Whether the host does `attempt`; `refusal` is the error code it refuses with. */
function allows(attempt: () => void, refusal: string): boolean {
  try {
    attempt();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === refusal) return false;
    throw error;
  }
}

/**
 * Whether a file can be linked: Windows keeps that from an ordinary account outside Developer Mode.
 * A directory needs no such right, see `linkDirectory`.
 */
export function canLinkFiles(): boolean {
  return inScratch((directory) => {
    const target = join(directory, 'target');
    writeFileSync(target, '');
    return allows(() => symlinkSync(target, join(directory, 'link'), 'file'), 'EPERM');
  });
}

/**
 * Whether `mkfifo` makes a FIFO: Windows has none, and the `mkfifo` of a POSIX layer there succeeds
 * with a shortcut that only the layer's own programs take for one, under the name with `.lnk` added.
 */
export function canMakeFifos(): boolean {
  return inScratch((directory) => {
    const path = join(directory, 'fifo');
    const { error, status, stderr } = spawnSync('mkfifo', [path], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    });
    if (error !== undefined) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (status !== 0) {
      if (stderr.includes('Operation not permitted')) return false;
      throw new Error(`mkfifo ended with ${status}: ${stderr}`);
    }
    return lstatSync(path, { throwIfNoEntry: false })?.isFIFO() ?? false;
  });
}

/**
 * Whether a mode takes access away: root reads and searches whatever a mode forbids, and Windows
 * keeps no read or search permission in one.
 */
export function modesTakeAccessAway(): boolean {
  return inScratch((directory) => {
    const file = join(directory, 'unreadable');
    writeFileSync(file, '');
    chmodSync(file, 0o000);
    try {
      return !allows(() => closeSync(openSync(file, 'r')), 'EACCES');
    } finally {
      chmodSync(file, 0o600);
    }
  });
}
