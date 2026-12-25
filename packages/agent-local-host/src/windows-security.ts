import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';

import koffi from 'koffi';

// Administrators and SYSTEM can override any local ACL, as root can on POSIX.
const PRIVILEGED_SIDS = new Set(['BA', 'SY', 'S-1-5-32-544', 'S-1-5-18']);
const FULL_CONTROL = 0x1f01ff;
/** PROCESS_QUERY_LIMITED_INFORMATION and SYNCHRONIZE. */
const QUERY_AND_WAIT = 0x101000;
/** WAIT_TIMEOUT: the process whose handle was looked at has not ended. */
const STILL_RUNNING = 0x102;
const FIXED_SID_ALIASES: Record<string, string> = {
  SY: 'S-1-5-18',
  BA: 'S-1-5-32-544',
  LS: 'S-1-5-19',
  NS: 'S-1-5-20',
};

/** A complete owner/DACL descriptor, never a POSIX mode assertion on Windows. */
export function isPrivateWindowsSddl(sddl: string, sid: string, protectedAcl: boolean): boolean {
  const parsed = /^O:([^:]+)D:([A-Z]*)(\(.*\))$/u.exec(sddl);
  if (!parsed) return false;
  const owner = FIXED_SID_ALIASES[parsed[1]!] ?? parsed[1]!;
  if (owner !== sid && !PRIVILEGED_SIDS.has(owner)) return false;
  if (protectedAcl && !parsed[2]!.includes('P')) return false;
  const entries = [...parsed[3]!.matchAll(/\(([^()]*)\)/gu)];
  if (!entries.length || entries.map((entry) => entry[0]).join('') !== parsed[3]) return false;
  let ownerAccess = false;
  for (const entry of entries) {
    const fields = entry[1]!.split(';');
    if (fields.length !== 6 || fields[0] !== 'A' || fields[3] || fields[4]) return false;
    const trustee = FIXED_SID_ALIASES[fields[5]!] ?? fields[5]!;
    if (trustee !== sid && !PRIVILEGED_SIDS.has(trustee)) return false;
    const rights =
      fields[2] === 'FA'
        ? FULL_CONTROL
        : /^0x[0-9a-f]+$/iu.test(fields[2]!)
          ? Number(fields[2])
          : 0;
    if (trustee === sid && !fields[1]!.includes('IO') && (rights & FULL_CONTROL) === FULL_CONTROL)
      ownerAccess = true;
  }
  return ownerAccess;
}

function loadApi() {
  if (process.platform !== 'win32') throw new Error('Windows security requires Windows.');
  const kernel = koffi.load('kernel32.dll');
  const security = koffi.load('advapi32.dll');
  const securityAttributes = koffi.struct({
    length: 'uint32_t',
    descriptor: 'void*',
    inherit: 'int',
  });
  return {
    securityAttributes,
    createDirectory: kernel.func('__stdcall', 'CreateDirectoryW', 'int', [
      'str16',
      koffi.pointer(securityAttributes),
    ]),
    error: kernel.func('uint32_t __stdcall GetLastError()'),
    currentProcess: kernel.func('void* __stdcall GetCurrentProcess()'),
    close: kernel.func('int __stdcall CloseHandle(void*)'),
    free: kernel.func('void* __stdcall LocalFree(void*)'),
    openProcess: kernel.func('void* __stdcall OpenProcess(uint32_t, int, uint32_t)'),
    wait: kernel.func('uint32_t __stdcall WaitForSingleObject(void*, uint32_t)'),
    processTimes: kernel.func('int __stdcall GetProcessTimes(void*, void*, void*, void*, void*)'),
    attributes: kernel.func('uint32_t __stdcall GetFileAttributesW(str16)'),
    openToken: security.func('int __stdcall OpenProcessToken(void*, uint32_t, _Out_ void**)'),
    tokenInfo: security.func(
      'int __stdcall GetTokenInformation(void*, uint32_t, void*, uint32_t, _Out_ uint32_t*)',
    ),
    sidString: security.func('int __stdcall ConvertSidToStringSidW(void*, _Out_ void**)'),
    getSecurity: security.func(
      'uint32_t __stdcall GetNamedSecurityInfoW(str16, int, uint32_t, _Out_ void**, void*, _Out_ void**, void*, _Out_ void**)',
    ),
    descriptorControl: security.func(
      'int __stdcall GetSecurityDescriptorControl(void*, _Out_ uint16_t*, _Out_ uint32_t*)',
    ),
    getAce: security.func('int __stdcall GetAce(void*, uint32_t, _Out_ void**)'),
    descriptor: security.func(
      'int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, _Out_ void**, void*)',
    ),
  };
}

let cachedApi: ReturnType<typeof loadApi> | undefined;
const api = () => (cachedApi ??= loadApi());
let cachedSid: string | undefined;

function numericSid(pointer: unknown): string {
  const win = api();
  const text: unknown[] = [null];
  if (!pointer || !win.sidString(pointer, text))
    throw new Error('Unable to decode Windows owner SID.');
  try {
    const sid = String(koffi.decode.string16(text[0]));
    if (!/^S-1-[0-9-]+$/u.test(sid)) throw new Error('Invalid Windows owner SID.');
    return sid;
  } finally {
    win.free(text[0]);
  }
}

function tokenSid(processHandle: unknown): string {
  const win = api();
  const token: unknown[] = [null];
  if (!win.openToken(processHandle, 8, token))
    throw new Error('Unable to read Windows process owner.');
  try {
    const length = [0];
    win.tokenInfo(token[0], 1, null, 0, length);
    if (!length[0] || length[0] > 65536) throw new Error('Invalid Windows process owner size.');
    // TOKEN_USER embeds a SID pointer into this storage, used by the next native call.
    const buffer = koffi.alloc('uint8_t', length[0]);
    try {
      if (!win.tokenInfo(token[0], 1, buffer, length[0], length))
        throw new Error('Unable to read Windows process owner.');
      return numericSid(koffi.decode(buffer, 'void*'));
    } finally {
      koffi.free(buffer);
    }
  } finally {
    win.close(token[0]);
  }
}

export function currentWindowsSid(): string {
  return (cachedSid ??= tokenSid(api().currentProcess()));
}

function descriptorOf(path: string): string {
  const win = api();
  const descriptor: unknown[] = [null];
  const owner: unknown[] = [null];
  const acl: unknown[] = [null];
  if (win.getSecurity(path, 1, 5, owner, null, acl, null, descriptor) !== 0)
    throw new Error('Unable to read Windows access protection.');
  try {
    const control = [0];
    const revision = [0];
    if (!acl[0] || !win.descriptorControl(descriptor[0], control, revision))
      throw new Error('Unable to decode Windows access protection.');
    // SDDL abbreviates domain-relative accounts (for example LA). Read the actual
    // binary SIDs instead: a matching RID alone never establishes the same account.
    const count = koffi.decode(acl[0], 4, 'uint16_t') as number;
    const entries: string[] = [];
    for (let index = 0; index < count; index++) {
      const ace: unknown[] = [null];
      if (!win.getAce(acl[0], index, ace)) throw new Error('Unable to read Windows access entry.');
      const header = Buffer.from(koffi.decode(ace[0], 'uint8_t', 8));
      if (header[0] !== 0 || header.readUInt16LE(2) < 16 || (header[1]! & ~0x1f) !== 0)
        throw new Error('Unsupported Windows access entry.');
      const flags = [
        [1, 'OI'],
        [2, 'CI'],
        [4, 'NP'],
        [8, 'IO'],
        [16, 'ID'],
      ] as const;
      const inheritance = flags
        .filter(([bit]) => (header[1]! & bit) !== 0)
        .map(([, flag]) => flag)
        .join('');
      const trustee = numericSid(koffi.address(ace[0]) + 8n);
      entries.push(`(A;${inheritance};0x${header.readUInt32LE(4).toString(16)};;;${trustee})`);
    }
    return `O:${numericSid(owner[0])}D:${control[0]! & 0x1000 ? 'P' : ''}${entries.join('')}`;
  } finally {
    win.free(descriptor[0]);
  }
}

function assertLocalPath(path: string): void {
  const stat = lstatSync(path);
  const attributes = api().attributes(path);
  if (attributes === 0xffffffff || (attributes & 0x400) !== 0 || stat.isSymbolicLink()) {
    throw new Error('Windows supervised storage cannot be a reparse point.');
  }
}

/**
 * Throws unless `path` is of the kind asked for, no reparse point, owned by this user or a privileged
 * account, and open to nobody else. A directory must also refuse what its parent would hand down,
 * unless `inheritedAccess` takes one that is private by what it inherits.
 */
export function assertWindowsPrivatePath(
  path: string,
  directory: boolean,
  options: { readonly inheritedAccess?: boolean } = {},
): void {
  assertLocalPath(path);
  const stat = lstatSync(path);
  if (directory ? !stat.isDirectory() : !stat.isFile())
    throw new Error('Invalid Windows supervised storage type.');
  const protectedAcl = directory && options.inheritedAccess !== true;
  if (!isPrivateWindowsSddl(descriptorOf(path), currentWindowsSid(), protectedAcl)) {
    throw new Error('Windows supervised storage is not private to this user.');
  }
}

/** Apply the private descriptor at creation: an inherited ACL is never briefly exposed. */
export function createWindowsPrivateDirectory(path: string, exclusive = false): void {
  try {
    assertWindowsPrivatePath(path, true);
    if (exclusive) throw new Error('Windows supervised directory already exists.');
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const parent = dirname(path);
  try {
    assertLocalPath(parent);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error;
    createWindowsPrivateDirectory(parent);
  }
  const win = api();
  const descriptor: unknown[] = [null];
  const sid = currentWindowsSid();
  if (!win.descriptor(`O:${sid}D:P(A;OICI;FA;;;${sid})`, 1, descriptor, null))
    throw new Error('Unable to build Windows access protection.');
  try {
    if (
      !win.createDirectory(path, {
        length: koffi.sizeof(win.securityAttributes),
        descriptor: descriptor[0],
        inherit: 0,
      }) &&
      (exclusive || win.error() !== 183)
    )
      throw new Error('Unable to create private Windows supervised directory.');
  } finally {
    win.free(descriptor[0]);
  }
  assertWindowsPrivatePath(path, true);
}

/**
 * What `read` finds on a process that runs, or undefined. Windows keeps an ended process, its pid and
 * its times included, for as long as anything holds a handle on it, as the process that started it
 * does; so that it can be opened does not say it runs. Its handle is signalled once it has ended.
 */
function readRunningProcess<T>(
  pid: number,
  read: (handle: unknown) => T | undefined,
): T | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  const win = api();
  const handle = win.openProcess(QUERY_AND_WAIT, 0, pid);
  if (!handle) return undefined;
  try {
    return win.wait(handle, 0) === STILL_RUNNING ? read(handle) : undefined;
  } finally {
    win.close(handle);
  }
}

function creationTimeOf(handle: unknown): string | undefined {
  const creation = Buffer.alloc(8);
  return api().processTimes(handle, creation, Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8))
    ? creation.readBigUInt64LE().toString()
    : undefined;
}

export function readWindowsProcessStartTime(pid: number): string | undefined {
  return readRunningProcess(pid, creationTimeOf);
}

/** PID and account are read from the same process handle, never from a recycled PID separately. */
export function readWindowsProcessIdentity(
  pid: number,
): { sid: string; startedAt: string } | undefined {
  try {
    return readRunningProcess(pid, (handle) => {
      const startedAt = creationTimeOf(handle);
      return startedAt === undefined ? undefined : { sid: tokenSid(handle), startedAt };
    });
  } catch {
    return undefined;
  }
}

export function withWindowsPrivateDescriptor<T>(use: (descriptor: unknown) => T): T {
  const win = api();
  const sid = currentWindowsSid();
  const descriptor: unknown[] = [null];
  if (!win.descriptor(`O:${sid}D:P(A;;FA;;;${sid})`, 1, descriptor, null))
    throw new Error('Unable to build Windows pipe protection.');
  try {
    return use(descriptor[0]);
  } finally {
    win.free(descriptor[0]);
  }
}
