import { symlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Links the directory `target` at `path` without needing a privilege: Windows grants an ordinary
 * account a junction but not a symbolic link, and `lstat`, `realpath` and `readdir` treat both as a
 * link. A junction holds only an absolute target, so a relative one is resolved here, against the
 * link's own directory, and the link is the same on every platform.
 */
export function linkDirectory(target: string, path: string): void {
  symlinkSync(
    resolve(dirname(path), target),
    path,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}
