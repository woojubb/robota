import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

import { sha256Hex } from '@robota-sdk/agent-core';
import { ensureOwnerOnlyDirectory } from '@robota-sdk/agent-core/node';
import type { IManagedConnectionBinding, IManagedTurnInput } from '@robota-sdk/agent-core';

import { refusal } from './refusal.js';

export interface INativeRestartStorage {
  readonly userRoot: string;
  readonly sessions: string;
}

/** The private package can build against a host that still has the original managed-run types. */
export interface INativeRestartPosition {
  readonly nativeSessionId: string;
  readonly nativeMessageId: string;
  readonly nativeTranscriptDigest?: string;
}

export interface INativeRestartInput extends IManagedTurnInput {
  readonly checkpointNativeRestart?: true;
  readonly restartPosition?: INativeRestartPosition;
}

export interface INativeTranscript {
  readonly scratch: string;
  readonly userRoot: string;
  readonly nativeSessionId: string;
  readonly resumed: boolean;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const SAFE_SESSION = /^[a-zA-Z0-9_-]{1,120}$/u;
const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Read only the verified binding's private transcript, with a single native session identity. */
function transcriptFile(scratch: string, nativeSessionId: string): string | undefined {
  if (!UUID.test(nativeSessionId)) return undefined;
  const projects = join(scratch, 'config', 'projects');
  if (!lstatSync(projects).isDirectory() || realpathSync(projects) !== projects) return undefined;
  const files: string[] = [];
  for (const project of readdirSync(projects, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const directory = join(projects, project.name);
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      if (file.name === `${nativeSessionId}.jsonl` && file.isFile())
        files.push(join(directory, file.name));
    }
  }
  return files.length === 1 ? files[0] : undefined;
}

function flushTranscriptDirectories(path: string, scratch: string): void {
  for (let directory = dirname(path); ; directory = dirname(directory)) {
    const descriptor = openSync(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    if (directory === dirname(scratch)) return;
  }
}

function fingerprintTranscript(
  contents: string,
  position: INativeRestartPosition,
  apiError?: true,
): string | undefined {
  if (!contents.endsWith('\n')) return undefined;
  const durable: string[] = [];
  let matched = false;
  for (const line of contents.split('\n').slice(0, -1)) {
    const row = record(JSON.parse(line));
    if (row === undefined || row['sessionId'] !== position.nativeSessionId) return undefined;
    const type = row['type'];
    // These summaries are independent of the continuation and may flush after its result.
    if (type === 'last-prompt' || type === 'cost-state') continue;
    if ((type === 'assistant' || type === 'user') && matched) return undefined;
    if (row['uuid'] === position.nativeMessageId) {
      if (
        type !== 'assistant' ||
        row['isSidechain'] !== false ||
        (apiError === true && row['isApiErrorMessage'] !== true)
      )
        return undefined;
      matched = true;
    }
    durable.push(line);
  }
  return matched ? sha256Hex(durable.join('\n')) : undefined;
}

/** Verify the native boundary and flush it before the host can acknowledge a new position. */
export function nativeTranscriptDigest(
  scratch: string,
  position: INativeRestartPosition,
  durable = false,
  apiError?: true,
): string | undefined {
  try {
    if (!UUID.test(position.nativeMessageId)) return undefined;
    const path = transcriptFile(scratch, position.nativeSessionId);
    if (path === undefined) return undefined;
    const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(descriptor);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > MAX_TRANSCRIPT_BYTES ||
        (process.getuid !== undefined && stat.uid !== process.getuid())
      )
        return undefined;
      const digest = fingerprintTranscript(readFileSync(descriptor, 'utf8'), position, apiError);
      if (digest !== undefined && durable) {
        fsyncSync(descriptor);
        flushTranscriptDirectories(path, scratch);
      }
      return digest;
    } finally {
      closeSync(descriptor);
    }
  } catch {
    // An unreadable transcript or a failed flush leaves the restart position unproven.
    return undefined;
  }
}

export function prepareNativeTranscript(input: {
  readonly provider: string;
  readonly storage: INativeRestartStorage;
  readonly binding: IManagedConnectionBinding;
  readonly route: readonly unknown[];
  readonly position?: INativeRestartPosition;
}): INativeTranscript {
  const { provider, storage, binding, route, position } = input;
  if (!SAFE_SESSION.test(binding.sessionId) || !UUID.test(binding.connectionId))
    throw refusal(provider, 'the host supplied an invalid native checkpoint owner');
  const sessionDir = relative(storage.userRoot, storage.sessions);
  if (
    sessionDir === '' ||
    isAbsolute(sessionDir) ||
    sessionDir === '..' ||
    sessionDir.startsWith(`..${sep}`)
  )
    throw refusal(provider, 'the native transcript directory must belong to the product state');
  const userRoot = realpathSync(storage.userRoot);
  const sessions = join(userRoot, sessionDir);
  const path = join(
    sessions,
    'journals',
    binding.sessionId,
    'native',
    binding.connectionId,
    sha256Hex(JSON.stringify(route)),
  );
  if (position !== undefined) {
    try {
      const stat = lstatSync(path);
      if (
        stat.isDirectory() &&
        realpathSync(path) === path &&
        (stat.mode & 0o777) === 0o700 &&
        (process.getuid === undefined || stat.uid === process.getuid()) &&
        position.nativeTranscriptDigest !== undefined &&
        nativeTranscriptDigest(path, position) === position.nativeTranscriptDigest
      )
        return {
          scratch: path,
          userRoot,
          nativeSessionId: position.nativeSessionId,
          resumed: true,
        };
    } catch {
      // An unreadable private directory is treated like an unproven transcript.
    }
    throw refusal(provider, 'the private native transcript no longer matches the saved position');
  }
  ensureOwnerOnlyDirectory(dirname(path), {
    withinRoot: userRoot,
    rejectSymlinks: true,
    durable: true,
  });
  mkdirSync(path, { mode: 0o700 });
  return { scratch: path, userRoot, nativeSessionId: randomUUID(), resumed: false };
}
