import { chmodSync, lstatSync, mkdirSync, statSync } from 'node:fs';

/**
 * Makes `directory` exist and, on POSIX, enterable by its owner alone. `mkdir` does not touch the
 * mode of a directory that already exists, so the mode is set and then read back; Windows has no such
 * mode, and the folder's inherited access rules govern there. A directory that is a link is refused:
 * it would put its contents wherever it points, and tightening it would tighten its target.
 */
export function ensureOwnerOnlyDirectory(directory: string): void {
  if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new Error('An owner-only directory must not be a symbolic link.');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  chmodSync(directory, 0o700);
  if ((statSync(directory).mode & 0o077) !== 0) {
    throw new Error('A directory kept group or other permissions after being made owner-only.');
  }
}
