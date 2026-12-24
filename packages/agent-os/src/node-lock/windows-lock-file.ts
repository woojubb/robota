import { toNamespacedPath } from 'node:path';

import * as koffi from 'koffi';

import { pauseSync } from './sync-pause.js';

import type { ILockFile } from './lock-file.js';

type THandle = bigint | null;

const READ_AND_WRITE = 0xc000_0000;
const READ_ATTRIBUTES = 0x80;
/** Read, write and delete sharing: a held file can still be read, linked and unlinked by its name. */
const SHARE_ALL = 0x7;
const CREATE_NEW = 1;
const OPEN_EXISTING = 3;
const ATTRIBUTE_NORMAL = 0x80;
const ATTRIBUTE_DIRECTORY = 0x10;
const ATTRIBUTE_REPARSE_POINT = 0x400;
const OPEN_REPARSE_POINT = 0x0020_0000;
const BACKUP_SEMANTICS = 0x0200_0000;
const FAIL_IMMEDIATELY = 1;
const EXCLUSIVE_LOCK = 2;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_LOCK_VIOLATION = 33;
const ERROR_IO_PENDING = 997;
const ATTRIBUTE_TAG_INFO_CLASS = 9;
const ID_INFO_CLASS = 18;
const FILE_ID_BYTES = 16;
/**
 * A refused open is asked for again this often, this far apart: about 20 ms in all. Windows refuses to
 * open a name that is being removed until every handle on its file is closed. The holder closes its own
 * right after it unlinks and a process that was looking at the file lets go within a moment; the name is
 * then gone, or another file stands there. A handle kept open for longer leaves the name refused.
 */
const OPEN_ATTEMPTS = 5;
const OPEN_PAUSE_MS = 5;
/**
 * The one byte that is locked, far past any content: a byte-range lock on Windows refuses reads of
 * the range to every other handle, and the record at the start of the file must stay readable.
 */
const LOCKED_BYTE = {
  Internal: 0,
  InternalHigh: 0,
  Offset: 0,
  OffsetHigh: 0x4000_0000,
  hEvent: null,
};

interface IWindowsApi {
  readonly open: (
    path: string,
    access: number,
    sharing: number,
    security: null,
    disposition: number,
    flags: number,
    template: null,
  ) => THandle;
  readonly close: (handle: THandle) => boolean;
  readonly lastError: () => number;
  readonly lock: (
    handle: THandle,
    flags: number,
    reserved: number,
    bytesLow: number,
    bytesHigh: number,
    region: object,
  ) => boolean;
  readonly unlock: (
    handle: THandle,
    reserved: number,
    bytesLow: number,
    bytesHigh: number,
    region: object,
  ) => boolean;
  readonly seek: (handle: THandle, distance: number, position: null, method: number) => boolean;
  readonly read: (
    handle: THandle,
    buffer: Uint8Array,
    bytes: number,
    count: number[],
    overlapped: null,
  ) => boolean;
  readonly write: (
    handle: THandle,
    buffer: Uint8Array,
    bytes: number,
    count: number[],
    overlapped: null,
  ) => boolean;
  readonly flush: (handle: THandle) => boolean;
  readonly attributes: (handle: THandle, kind: number, output: object, size: number) => boolean;
  readonly attributesSize: number;
  readonly id: (handle: THandle, kind: number, output: object, size: number) => boolean;
  readonly idSize: number;
}

let api: IWindowsApi | undefined;
// Bun aborts when Koffi's finalizer for a collected library handle runs, so the handle is kept.
const libraries: koffi.LibraryHandle[] = [];

function windowsApi(): IWindowsApi {
  if (api !== undefined) return api;
  const kernel = koffi.load('kernel32.dll');
  libraries.push(kernel);
  // Unnamed types: Koffi refuses a second type of one name, and two builds of this module may load.
  const handle = koffi.pointer(koffi.opaque());
  const region = koffi.struct({
    Internal: 'uintptr_t',
    InternalHigh: 'uintptr_t',
    Offset: 'uint32_t',
    OffsetHigh: 'uint32_t',
    hEvent: 'void *',
  });
  const attributes = koffi.struct({ FileAttributes: 'uint32_t', ReparseTag: 'uint32_t' });
  const id = koffi.struct({
    VolumeSerialNumber: 'uint64_t',
    FileId: koffi.array('uint8_t', FILE_ID_BYTES, 'Typed'),
  });
  const information = (output: koffi.TypeObject): IWindowsApi['attributes'] =>
    kernel.func('GetFileInformationByHandleEx', 'bool', [
      handle,
      'int32_t',
      koffi.out(koffi.pointer(output)),
      'uint32_t',
    ]);
  const transfer = (name: 'ReadFile' | 'WriteFile'): IWindowsApi['read'] =>
    kernel.func(name, 'bool', [
      handle,
      name === 'ReadFile' ? koffi.out(koffi.pointer('uint8_t')) : koffi.pointer('uint8_t'),
      'uint32_t',
      koffi.out(koffi.pointer('uint32_t')),
      'void *',
    ]);
  api = {
    open: kernel.func('CreateFileW', handle, [
      koffi.pointer('char16_t'),
      'uint32_t',
      'uint32_t',
      'void *',
      'uint32_t',
      'uint32_t',
      handle,
    ]),
    close: kernel.func('CloseHandle', 'bool', [handle]),
    lastError: kernel.func('GetLastError', 'uint32_t', []),
    lock: kernel.func('LockFileEx', 'bool', [
      handle,
      'uint32_t',
      'uint32_t',
      'uint32_t',
      'uint32_t',
      koffi.pointer(region),
    ]),
    unlock: kernel.func('UnlockFileEx', 'bool', [
      handle,
      'uint32_t',
      'uint32_t',
      'uint32_t',
      koffi.pointer(region),
    ]),
    seek: kernel.func('SetFilePointerEx', 'bool', [handle, 'int64_t', 'void *', 'uint32_t']),
    read: transfer('ReadFile'),
    write: transfer('WriteFile'),
    flush: kernel.func('FlushFileBuffers', 'bool', [handle]),
    attributes: information(attributes),
    attributesSize: koffi.sizeof(attributes),
    id: information(id),
    idSize: koffi.sizeof(id),
  };
  return api;
}

function isInvalid(handle: THandle): boolean {
  return handle === null || BigInt.asIntN(64, handle) === -1n;
}

function failure(windows: IWindowsApi, action: string): Error {
  return new Error(`Could not ${action} (Windows error ${windows.lastError()}).`);
}

/** The volume and the file on it that `handle` has open. */
function identityOf(
  windows: IWindowsApi,
  handle: THandle,
): { readonly device: string; readonly identity: string } {
  const info: { VolumeSerialNumber?: bigint | number; FileId?: Uint8Array } = {};
  if (!windows.id(handle, ID_INFO_CLASS, info, windows.idSize)) {
    throw failure(windows, 'identify a lock file');
  }
  if (info.VolumeSerialNumber === undefined || info.FileId?.length !== FILE_ID_BYTES) {
    throw new Error('Windows identified a lock file in a form this package does not read.');
  }
  const device = BigInt(info.VolumeSerialNumber).toString();
  return { device, identity: `${device}:${Buffer.from(info.FileId).toString('hex')}` };
}

class WindowsLockFile implements ILockFile {
  readonly device: string;
  readonly identity: string;
  readonly #windows: IWindowsApi;
  readonly #handle: THandle;
  #locked = false;
  #closed = false;

  constructor(windows: IWindowsApi, handle: THandle) {
    this.#windows = windows;
    this.#handle = handle;
    ({ device: this.device, identity: this.identity } = identityOf(windows, handle));
  }

  tryLock(kind: 'shared' | 'exclusive'): boolean {
    const windows = this.#windows;
    // Windows grants no second lock on a range its handle already locked, so a conversion lets go first.
    if (this.#locked) {
      if (!windows.unlock(this.#handle, 0, 1, 0, LOCKED_BYTE)) {
        throw failure(windows, 'let go of a file lock');
      }
      this.#locked = false;
    }
    const flags = FAIL_IMMEDIATELY | (kind === 'exclusive' ? EXCLUSIVE_LOCK : 0);
    if (windows.lock(this.#handle, flags, 0, 1, 0, LOCKED_BYTE)) {
      this.#locked = true;
      return true;
    }
    const code = windows.lastError();
    if (code === ERROR_LOCK_VIOLATION || code === ERROR_IO_PENDING) return false;
    throw new Error(`The kernel refused a file lock (Windows error ${code}).`);
  }

  isAt(path: string): boolean {
    const windows = this.#windows;
    const named = windows.open(
      toNamespacedPath(path),
      READ_ATTRIBUTES,
      SHARE_ALL,
      null,
      OPEN_EXISTING,
      OPEN_REPARSE_POINT | BACKUP_SEMANTICS,
      null,
    );
    // A path that cannot be opened is not shown to name this file.
    if (isInvalid(named)) return false;
    try {
      return identityOf(windows, named).identity === this.identity;
    } finally {
      windows.close(named);
    }
  }

  read(limit: number): Buffer {
    const windows = this.#windows;
    if (!windows.seek(this.#handle, 0, null, 0)) throw failure(windows, 'read a lock file');
    const bytes = Buffer.alloc(limit);
    let length = 0;
    while (length < limit) {
      const count = [0];
      if (!windows.read(this.#handle, bytes.subarray(length), limit - length, count, null)) {
        throw failure(windows, 'read a lock file');
      }
      if (count[0] === 0) break;
      length += count[0] as number;
    }
    return bytes.subarray(0, length);
  }

  write(bytes: Uint8Array): void {
    const windows = this.#windows;
    let written = 0;
    while (written < bytes.length) {
      const count = [0];
      if (
        !windows.write(this.#handle, bytes.subarray(written), bytes.length - written, count, null)
      ) {
        throw failure(windows, 'write a lock file');
      }
      if (count[0] === 0) throw new Error('Windows wrote nothing to a lock file.');
      written += count[0] as number;
    }
    if (!windows.flush(this.#handle)) throw failure(windows, 'flush a lock file');
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#windows.close(this.#handle);
  }
}

function adopt(windows: IWindowsApi, handle: THandle): WindowsLockFile {
  try {
    return new WindowsLockFile(windows, handle);
  } catch (error) {
    windows.close(handle);
    throw error;
  }
}

/**
 * A handle of its own, opened with `CreateFileW`: a Node file descriptor cannot be turned into the
 * handle `LockFileEx` needs. No security attributes are passed, so no child process inherits it.
 */
export function createWindowsLockFile(path: string): ILockFile {
  const windows = windowsApi();
  const handle = windows.open(
    toNamespacedPath(path),
    READ_AND_WRITE,
    SHARE_ALL,
    null,
    CREATE_NEW,
    ATTRIBUTE_NORMAL,
    null,
  );
  if (isInvalid(handle)) throw failure(windows, 'create a lock file');
  return adopt(windows, handle);
}

export function openWindowsLockFile(path: string): ILockFile | 'absent' | 'obstructed' {
  const windows = windowsApi();
  let handle: THandle;
  for (let attempt = 1; ; attempt += 1) {
    handle = windows.open(
      toNamespacedPath(path),
      READ_AND_WRITE,
      SHARE_ALL,
      null,
      OPEN_EXISTING,
      ATTRIBUTE_NORMAL | OPEN_REPARSE_POINT,
      null,
    );
    if (!isInvalid(handle)) break;
    const code = windows.lastError();
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return 'absent';
    if (attempt === OPEN_ATTEMPTS) return 'obstructed';
    pauseSync(OPEN_PAUSE_MS);
  }
  const tag: { FileAttributes?: number } = {};
  if (!windows.attributes(handle, ATTRIBUTE_TAG_INFO_CLASS, tag, windows.attributesSize)) {
    const error = failure(windows, 'inspect a lock file');
    windows.close(handle);
    throw error;
  }
  if (((tag.FileAttributes ?? 0) & (ATTRIBUTE_DIRECTORY | ATTRIBUTE_REPARSE_POINT)) !== 0) {
    windows.close(handle);
    return 'obstructed';
  }
  return adopt(windows, handle);
}
