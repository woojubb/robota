import { constants } from 'node:fs';

import * as koffi from 'koffi';

/**
 * The open flag that keeps a descriptor out of every process this one starts. Node sets close-on-exec
 * on every descriptor it opens and Bun does not, so each lock file is opened with it: a child that
 * inherited the descriptor would keep the lock after its parent ended. Node's constants do not name
 * the flag.
 */
export const CLOSE_ON_EXEC =
  (constants as { readonly O_CLOEXEC?: number }).O_CLOEXEC ??
  (process.platform === 'darwin' ? 0x0100_0000 : 0x0008_0000);

let library: koffi.LibraryHandle | undefined;

/**
 * The C library, loaded once and kept for the life of the process: Bun aborts when Koffi's finalizer
 * for a collected library handle runs, so the handle must never become garbage.
 */
export function posixLibc(): koffi.LibraryHandle {
  library ??= koffi.load(
    process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
  );
  return library;
}

const OPERATIONS = { shared: 1, exclusive: 2, unlock: 8 } as const;
const LOCK_NB = 4;

type TFlock = (descriptor: number, operation: number) => number;
let flock: TFlock | undefined;

/**
 * `flock(2)` on an open descriptor, never waiting: whether the kernel granted it. The lock belongs to
 * the open file, so a second open of the same file conflicts with the first, in one process as
 * between two. Asking for another kind converts the lock the descriptor holds, and a conversion that
 * is refused may leave it with none (Linux drops the old lock first).
 */
export function tryFlock(descriptor: number, operation: keyof typeof OPERATIONS): boolean {
  flock ??= posixLibc().func('int flock(int fd, int operation)') as TFlock;
  for (;;) {
    if (flock(descriptor, OPERATIONS[operation] | LOCK_NB) === 0) return true;
    const errno = koffi.errno();
    if (errno === koffi.os.errno.EAGAIN || errno === koffi.os.errno.EWOULDBLOCK) return false;
    if (errno !== koffi.os.errno.EINTR) {
      throw new Error(`The kernel refused a file lock (errno ${errno}).`);
    }
  }
}
