import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';

import { readProcessStartTime as readCoreProcessStartTime } from '@robota-sdk/agent-core/node';
import { admitLocalPeerDirectory, ensureGuardedDirectory } from '@robota-sdk/agent-remote-pairing/local';
import { userRootNamespace } from './workspace-root-broker-directory.js';
import { connectWindowsControlPipe, windowsControlPipePath, type IControlChannel } from './windows-control-pipe.js';
import { assertWindowsPrivatePath, createWindowsPrivateDirectory, readWindowsProcessStartTime } from './windows-security.js';

import type { IStepDeadline } from './within-deadline.js';

export const SUPERVISED_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const MAX_CONTROL_FRAME_BYTES = 4_096;
const GENERATION_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
export interface IRegistration {
  readonly id: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly generation?: string;
}
export function isGeneration(value: unknown): value is string {
  return typeof value === 'string' && GENERATION_PATTERN.test(value);
}
export function readRegisteredProcessStartTime(pid: number): string | undefined {
  return readCoreProcessStartTime(pid, { readWindows: readWindowsProcessStartTime });
}

export function probeRegisteredPid(pid: number): 'present' | 'absent' | 'unknown' {
  try { process.kill(pid, 0); return 'present'; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'absent' : 'unknown'; }
}

export function verifyExistingDirectory(directory: string): void {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform !== 'win32' &&
    (stat.uid !== (process.getuid?.() ?? 0) || (stat.mode & 0o077) !== 0))) {
    throw new Error('Supervised session directory is not private to this user.');
  }
  if (process.platform === 'win32') {
    assertWindowsPrivatePath(directory, true);
    return;
  }
  const admission = admitLocalPeerDirectory(directory, { expectedUid: process.getuid?.() ?? 0 });
  if (!admission.admitted) throw new Error('Supervised session directory was refused.');
}

export function ensurePrivateDirectory(directory: string): void {
  try {
    verifyExistingDirectory(directory);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (process.platform === 'win32') {
    createWindowsPrivateDirectory(directory);
    verifyExistingDirectory(directory);
    return;
  }
  const admission = ensureGuardedDirectory(directory, { expectedUid: process.getuid?.() ?? 0 });
  if (!admission.admitted) throw new Error('Unable to create a private supervised session directory.');
  verifyExistingDirectory(directory);
}

export function sessionDirectory(root: string, id: string): string {
  if (!SUPERVISED_ID_PATTERN.test(id)) throw new Error('Invalid supervised session ID.');
  return join(root, id);
}

// macOS truncates overlong Unix-domain paths on some Node/runtime combinations.
const MAX_SOCKET_PATH_BYTES = 100;

/** The supervised directory is too deep for a Unix-domain socket; the message says how to move it. */
export class SupervisedControlPathTooLongError extends Error {
  constructor(readonly directory: string) {
    super(`Supervised session control socket path is too long under ${directory}: a local socket path ` +
      `allows ${MAX_SOCKET_PATH_BYTES} bytes. Set PRODUCT_USER_STATE_DIR to a shorter absolute path, or set XDG_RUNTIME_DIR to a short ` +
      'private directory for every CLI command.');
    this.name = 'SupervisedControlPathTooLongError';
  }
}

/** A well-formed id with no registration: it never ran here, or its runtime has left. Names no path. */
export class SupervisedSessionNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`No supervised session ${id} exists.`);
    this.name = 'SupervisedSessionNotFoundError';
  }
}

/** Only the socket may leave a managed root. Registrations, grants and start locks stay together. */
export function controlSocketPath(root: string, id: string, placement: 'explicit' | 'managed' = 'explicit'): string {
  if (process.platform === 'win32') return windowsControlPipePath(root, id);
  const name = createHash('sha256').update(id).digest('hex').slice(0, 16);
  const socketPath = join(root, `${name}.sock`);
  if (Buffer.byteLength(socketPath, 'utf8') <= MAX_SOCKET_PATH_BYTES) return socketPath;
  if (placement !== 'managed') throw new SupervisedControlPathTooLongError(root);
  const owner = process.getuid?.();
  if (owner === undefined) throw new Error('The control socket owner could not be determined.');
  const namespace = userRootNamespace(sessionDirectory(root, id));
  return join('/tmp', `agent-control-${owner}-${namespace}`, 'control.sock');
}

/**
 * Read a regular file this user owns, never through a link. The checks run on the descriptor that
 * is then read, so a file swapped in at the path after they pass is never the one read; a FIFO is
 * refused without blocking. Anything that fails a check throws `refusal`; a missing file throws the
 * system error, so callers can still tell ENOENT apart.
 */
export function readOwnedFile(
  file: string,
  rules: { readonly ownerOnly: boolean; readonly maxBytes?: number; readonly refusal: string },
): string {
  if (process.platform === 'win32') {
    verifyExistingDirectory(dirname(file));
    assertWindowsPrivatePath(file, false);
  }
  let fd: number;
  try {
    // The mode is a no-op without O_CREAT; it is passed so the open states an owner-only mode,
    // which is what static analysis looks for on an open.
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Not a regular file: a link under O_NOFOLLOW (ELOOP; EMLINK on some BSDs) or a socket.
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'ENXIO' || code === 'EOPNOTSUPP') {
      throw new Error(rules.refusal);
    }
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.uid !== (process.getuid?.() ?? 0) ||
      (rules.ownerOnly && (stat.mode & 0o077) !== 0))) ||
      (rules.maxBytes !== undefined && stat.size > rules.maxBytes)) {
      throw new Error(rules.refusal);
    }
    if (process.platform === 'win32') {
      // Windows opens through a link and tells who may read a file by its path alone. So the path is
      // judged again now that the file is open, and has to name that very file.
      assertWindowsPrivatePath(file, false);
      if (lstatSync(file, { bigint: true }).ino !== fstatSync(fd, { bigint: true }).ino) {
        throw new Error(rules.refusal);
      }
    }
    // The size is checked again on what was read: the file may have grown since `fstat`.
    const bytes = readFileSync(fd);
    if (rules.maxBytes !== undefined && bytes.length > rules.maxBytes) throw new Error(rules.refusal);
    return bytes.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function readRegistration(directory: string, id: string): IRegistration {
  verifyExistingDirectory(directory);
  const record = JSON.parse(readOwnedFile(join(directory, 'state.json'), {
    ownerOnly: true, maxBytes: MAX_CONTROL_FRAME_BYTES, refusal: 'Supervised session record was refused.',
  })) as unknown;
  if (typeof record !== 'object' || record === null ||
    !('id' in record) || record.id !== id ||
    !('pid' in record) || !Number.isSafeInteger(record.pid) || Number(record.pid) <= 0 ||
    !('startedAt' in record) || typeof record.startedAt !== 'string' ||
    ('generation' in record && !isGeneration(record.generation))) {
    throw new Error('Supervised session record is invalid.');
  }
  return {
    id, pid: Number(record.pid), startedAt: record.startedAt,
    ...('generation' in record && isGeneration(record.generation) ? { generation: record.generation } : {}),
  };
}

/** `limit` is that of the wait for a free pipe on Windows; a socket is connected to at once or not at all. */
export async function connectControlSocket(
  directory: string,
  id: string,
  signal?: AbortSignal,
  limit?: IStepDeadline,
): Promise<IControlChannel> {
  verifyExistingDirectory(directory);
  const socketPath = controlSocketPath(dirname(directory), id, 'managed');
  if (process.platform === 'win32') return connectWindowsControlPipe(socketPath, readRegistration(directory, id), signal, limit);
  if (dirname(socketPath) !== dirname(directory)) verifyExistingDirectory(dirname(socketPath));
  const info = lstatSync(socketPath);
  if (!info.isSocket() || info.uid !== (process.getuid?.() ?? 0)) throw new Error('Supervised session control socket was refused.');
  return createConnection(socketPath);
}


export function verifyLiveOwner(
  root: string,
  id: string,
  expectedGeneration?: string,
): { readonly directory: string; readonly record: IRegistration; readonly generation: string } {
  const directory = sessionDirectory(root, id);
  let record: IRegistration;
  try {
    record = readRegistration(directory, id);
  } catch (error) {
    // No registration directory, or none holding a record (a runtime on its way out is in that state
    // for an instant): the id is not registered. Every other failure to read it stays as it was.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new SupervisedSessionNotFoundError(id);
    throw error;
  }
  if (record.generation === undefined) throw new Error('Supervised session registration cannot be controlled.');
  if (expectedGeneration !== undefined && record.generation !== expectedGeneration) {
    throw new Error('Supervised session changed since it was listed.');
  }
  const currentStart = readRegisteredProcessStartTime(record.pid);
  if (currentStart === undefined || currentStart !== record.startedAt) {
    throw new Error('Supervised session is not proven alive.');
  }
  return { directory, record, generation: record.generation };
}

/** Revalidate the selected runtime start before connecting its owner-link carrier. */
export async function openRegisteredControlStream(
  root: string,
  id: string,
  generation: string,
  signal?: AbortSignal,
  limit?: IStepDeadline,
): Promise<IControlChannel> {
  signal?.throwIfAborted();
  const live = verifyLiveOwner(root, id, generation);
  return connectControlSocket(live.directory, id, signal, limit);
}
