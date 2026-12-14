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
import { dirname, join } from 'node:path';

import { sha256Hex } from '@robota-sdk/agent-core';
import { ensureOwnerOnlyDirectory, isPathInside } from '@robota-sdk/agent-core/node';
import type { IManagedConnectionBinding, IManagedRestartPosition } from '@robota-sdk/agent-core';

import { refusal } from './refusal.js';

/** The private directory of one connection and the state root the native sandbox must not read. */
export interface INativeConnectionDirectory {
  readonly directory: string;
  readonly stateRoot: string;
}

/** Where the host keeps what one connection must retain across a restart. */
export type TNativeRestartStorage = (connection: {
  readonly sessionId: string;
  readonly connectionId: string;
}) => INativeConnectionDirectory;

export interface INativeInterruptionPosition {
  readonly nativePromptId: string;
  readonly nativeAssistantId: string;
  readonly hostMessageId: string;
  readonly promptDigest: string;
  readonly replyDigest: string;
}

/** Where a native turn ended in the private transcript, as the host's saved message names it. */
export interface INativeRestartPosition {
  readonly after: 'completed' | 'rejected' | 'interrupted';
  readonly nativeSessionId: string;
  readonly nativeMessageId: string;
  /** The identity of the message the host saved for the turn's end. */
  readonly hostMessageId: string;
  readonly nativeTranscriptDigest?: string;
  readonly interruption?: INativeInterruptionPosition;
}

export interface INativeTranscript {
  readonly scratch: string;
  readonly stateRoot: string;
  readonly nativeSessionId: string;
  readonly resumed: boolean;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
/** The opaque state this provider hands the host, and the only one it reads back. */
export const NATIVE_STATE_KIND = 'native-transcript';
const NATIVE_STATE_VERSION = 1;
const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
export const NATIVE_INTERRUPTION_MARKER = '[Request interrupted by user]';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function nativeSingleText(content: unknown): string | undefined {
  const block = Array.isArray(content) && content.length === 1 ? record(content[0]) : undefined;
  return block?.['type'] === 'text' && typeof block['text'] === 'string'
    ? block['text']
    : undefined;
}

function matchesInterruptedRows(
  proof: INativeInterruptionPosition,
  prompt: Record<string, unknown> | undefined,
  assistant: Record<string, unknown> | undefined,
  marker: Record<string, unknown>,
  assistantParent: string,
): boolean {
  const promptMessage = record(prompt?.['message']);
  const assistantMessage = record(assistant?.['message']);
  const markerMessage = record(marker['message']);
  const promptText = promptMessage?.['content'];
  const replyText = nativeSingleText(assistantMessage?.['content']);
  return (
    prompt?.['type'] === 'user' &&
    prompt['isSidechain'] === false &&
    prompt['uuid'] === proof.nativePromptId &&
    promptMessage?.['role'] === 'user' &&
    typeof promptText === 'string' &&
    sha256Hex(promptText) === proof.promptDigest &&
    assistant?.['type'] === 'assistant' &&
    assistant['isSidechain'] === false &&
    assistant['uuid'] === proof.nativeAssistantId &&
    assistant['parentUuid'] === assistantParent &&
    assistant['isApiErrorMessage'] !== true &&
    assistantMessage?.['role'] === 'assistant' &&
    assistantMessage['id'] === proof.hostMessageId &&
    replyText !== undefined &&
    replyText.trim().length > 0 &&
    sha256Hex(replyText) === proof.replyDigest &&
    marker['type'] === 'user' &&
    marker['isSidechain'] === false &&
    marker['parentUuid'] === proof.nativeAssistantId &&
    markerMessage?.['role'] === 'user' &&
    nativeSingleText(markerMessage['content']) === NATIVE_INTERRUPTION_MARKER
  );
}

/** The pinned runtime may insert its token-count reminder between the prompt and the partial. */
function tokenReminderId(row: Record<string, unknown>, promptId: string): string | undefined {
  const attachment = record(row['attachment']);
  const uuid = row['uuid'];
  if (
    row['isSidechain'] === false &&
    row['parentUuid'] === promptId &&
    row['message'] === undefined &&
    attachment?.['type'] === 'total_tokens_reminder' &&
    typeof attachment['text'] === 'string' &&
    Object.keys(attachment).length === 2 &&
    typeof uuid === 'string' &&
    UUID.test(uuid)
  )
    return uuid;
  return undefined;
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
  const proof = position.interruption;
  const boundaryIds = proof
    ? [proof.nativePromptId, proof.nativeAssistantId, position.nativeMessageId]
    : [];
  if (
    proof !== undefined &&
    (apiError === true ||
      Object.keys(proof).length !== 5 ||
      typeof proof.hostMessageId !== 'string' ||
      proof.hostMessageId.length === 0 ||
      new Set(boundaryIds).size !== boundaryIds.length ||
      boundaryIds.some((uuid) => typeof uuid !== 'string' || !UUID.test(uuid)))
  )
    return undefined;
  const seen = new Set<string>();
  let prior: Record<string, unknown> | undefined;
  let latest: Record<string, unknown> | undefined;
  let reminder: string | undefined;
  const durable: string[] = [];
  let matched = false;
  for (const line of contents.split('\n').slice(0, -1)) {
    const row = record(JSON.parse(line));
    if (row === undefined || row['sessionId'] !== position.nativeSessionId) return undefined;
    const type = row['type'];
    const uuid = row['uuid'];
    const repeated = typeof uuid === 'string' && seen.has(uuid);
    if (proof !== undefined && typeof uuid === 'string') {
      if (repeated && (boundaryIds.includes(uuid) || uuid === reminder)) return undefined;
      seen.add(uuid);
    }
    // These summaries are independent of the continuation and may flush after its result.
    if (type === 'last-prompt' || type === 'cost-state') continue;
    const conversationRow = type === 'assistant' || type === 'user';
    if (matched && (proof !== undefined || conversationRow)) return undefined;
    if (proof !== undefined && type === 'attachment' && latest?.['uuid'] === proof.nativePromptId) {
      if (reminder !== undefined || repeated) return undefined;
      reminder = tokenReminderId(row, proof.nativePromptId);
      if (reminder === undefined || boundaryIds.includes(reminder)) return undefined;
    }
    if (uuid === position.nativeMessageId) {
      if (
        proof === undefined
          ? type !== 'assistant' ||
            row['isSidechain'] !== false ||
            (apiError === true && row['isApiErrorMessage'] !== true)
          : !matchesInterruptedRows(proof, prior, latest, row, reminder ?? proof.nativePromptId)
      )
        return undefined;
      matched = true;
    }
    if (proof !== undefined && conversationRow) {
      prior = latest;
      latest = row;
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
  readonly storage: TNativeRestartStorage;
  readonly binding: IManagedConnectionBinding;
  readonly route: readonly unknown[];
  readonly position?: INativeRestartPosition;
}): INativeTranscript {
  const { provider, storage, binding, route, position } = input;
  const given = storage({ sessionId: binding.sessionId, connectionId: binding.connectionId });
  const stateRoot = realpathSync(given.stateRoot);
  const directory = realpathSync(given.directory);
  if (directory === stateRoot || !isPathInside(stateRoot, directory))
    throw refusal(provider, 'the native transcript directory must belong to the product state');
  const path = join(directory, sha256Hex(JSON.stringify(route)));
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
          stateRoot,
          nativeSessionId: position.nativeSessionId,
          resumed: true,
        };
    } catch {
      // An unreadable private directory is treated like an unproven transcript.
    }
    throw refusal(provider, 'the private native transcript no longer matches the saved position');
  }
  ensureOwnerOnlyDirectory(directory, {
    withinRoot: stateRoot,
    rejectSymlinks: true,
    durable: true,
  });
  mkdirSync(path, { mode: 0o700 });
  return { scratch: path, stateRoot, nativeSessionId: randomUUID(), resumed: false };
}

const STATE_KEYS = ['after', 'nativeSessionId', 'nativeMessageId', 'nativeTranscriptDigest'];
const INTERRUPTION_KEYS = ['nativePromptId', 'nativeAssistantId'];

/**
 * The position the host stores: the claims it checks against its own saved conversation, and the
 * identities of the private transcript, which only this provider reads. An interruption keeps the
 * digests in the claims alone, so the transcript is always checked against what the host verified.
 */
export function encodeRestartPosition(position: INativeRestartPosition): IManagedRestartPosition {
  const { interruption, nativeTranscriptDigest } = position;
  const claims: IManagedRestartPosition['claims'] =
    interruption === undefined
      ? {
          after: position.after === 'rejected' ? 'rejected' : 'completed',
          messageId: position.hostMessageId,
        }
      : {
          after: 'interrupted',
          messageId: interruption.hostMessageId,
          promptDigest: interruption.promptDigest,
          replyDigest: interruption.replyDigest,
        };
  return {
    claims,
    state: {
      kind: NATIVE_STATE_KIND,
      version: NATIVE_STATE_VERSION,
      value: {
        after: position.after,
        nativeSessionId: position.nativeSessionId,
        nativeMessageId: position.nativeMessageId,
        ...(nativeTranscriptDigest === undefined ? {} : { nativeTranscriptDigest }),
        ...(interruption === undefined
          ? {}
          : {
              interruption: {
                nativePromptId: interruption.nativePromptId,
                nativeAssistantId: interruption.nativeAssistantId,
              },
            }),
      },
    },
  };
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

/**
 * Read the position back, refusing anything this provider did not write or the host's claims do not
 * agree with: the state names the transcript, the claims name the host's saved message, and both
 * must describe the same turn end.
 */
export function decodeRestartPosition(
  provider: string,
  restart: IManagedRestartPosition,
): INativeRestartPosition {
  const unreadable = (): never => {
    throw refusal(provider, 'the saved native restart position is not one this provider wrote');
  };
  const { claims, state } = restart;
  const value = record(state.value);
  if (
    state.kind !== NATIVE_STATE_KIND ||
    state.version !== NATIVE_STATE_VERSION ||
    value === undefined
  )
    return unreadable();
  const interruption = value['interruption'];
  const proof = interruption === undefined ? undefined : record(interruption);
  if (
    !hasOnlyKeys(value, [...STATE_KEYS, 'interruption']) ||
    value['after'] !== claims.after ||
    typeof value['nativeSessionId'] !== 'string' ||
    !UUID.test(value['nativeSessionId']) ||
    typeof value['nativeMessageId'] !== 'string' ||
    !UUID.test(value['nativeMessageId']) ||
    typeof value['nativeTranscriptDigest'] !== 'string' ||
    !SHA256.test(value['nativeTranscriptDigest']) ||
    (interruption !== undefined && proof === undefined)
  )
    return unreadable();
  const base = {
    nativeSessionId: value['nativeSessionId'],
    nativeMessageId: value['nativeMessageId'],
    nativeTranscriptDigest: value['nativeTranscriptDigest'],
  };
  if (claims.after === 'interrupted') {
    if (
      proof === undefined ||
      !hasOnlyKeys(proof, INTERRUPTION_KEYS) ||
      typeof proof['nativePromptId'] !== 'string' ||
      typeof proof['nativeAssistantId'] !== 'string'
    )
      return unreadable();
    return {
      ...base,
      after: 'interrupted',
      hostMessageId: claims.messageId,
      interruption: {
        nativePromptId: proof['nativePromptId'],
        nativeAssistantId: proof['nativeAssistantId'],
        hostMessageId: claims.messageId,
        promptDigest: claims.promptDigest,
        replyDigest: claims.replyDigest,
      },
    };
  }
  // A rejected turn's saved message is the native rejection row itself.
  if (
    proof !== undefined ||
    (claims.after === 'rejected' && claims.messageId !== base.nativeMessageId)
  )
    return unreadable();
  return { ...base, after: claims.after, hostMessageId: claims.messageId };
}
