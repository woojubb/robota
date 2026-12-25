/**
 * Folders that belong to one process and must not outlive it.
 *
 * A run that promises to leave nothing behind keeps its working data in folders named for the
 * process that owns them. The owner holds a marker inside each, published before anything else goes
 * in, so whether the owner still runs is asked of that marker's lock like any other. An owner removes
 * its folder itself; one that dies first leaves the folder behind, and
 * {@link sweepStaleProcessScopedDirectories} removes it on a later start.
 */

import { lstatSync, mkdtempSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

import { holderFound, lookAtMarker, publishMarker, removeFreeMarker } from './marker-file.js';
import { ensureOwnerOnlyDirectory } from './owner-only-directory.js';

import type { IProcessMarkerHolder } from './process-marker-types.js';

/** `mkdtemp` appends exactly six characters from this alphabet. */
const RANDOM_SUFFIX = '[A-Za-z0-9]{6}';
/** The owner's marker in every process-scoped folder; it goes last when the folder is removed. */
export const PROCESS_OWNER_RECORD_NAME = '.owner.json';

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Removes everything in `directory` but its owner marker; a folder that is already gone holds nothing. */
function removeContents(directory: string): void {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  for (const name of names) {
    if (name === PROCESS_OWNER_RECORD_NAME) continue;
    rmSync(join(directory, name), { recursive: true, force: true });
  }
}

/** Removes `directory` once it is empty; one that is already gone is removed. */
function removeEmptied(directory: string): void {
  try {
    rmdirSync(directory);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

export interface ICreateProcessScopedDirectoryOptions {
  /**
   * `false` when `parent` is a host's existing directory that must be used as it is: it is not
   * created or tightened. By default `parent` is created if missing and made owner-only.
   */
  readonly prepareParent?: boolean;
}

/** A folder this process owns. */
export interface IProcessScopedDirectory {
  readonly path: string;
  /**
   * Removes the folder: what it holds first and the owner's marker last, so a removal that stops
   * part-way leaves a folder a later sweep still takes. Idempotent, also when the folder is already
   * gone.
   */
  remove(): void;
}

/**
 * Creates an owner-only folder named for this process under `parent`, with the owner's marker held
 * inside before anything else can go in.
 *
 * Unless told otherwise, `parent` is created and tightened here, so it must be a directory the host
 * owns for this purpose, never a shared one such as the operating-system temporary directory.
 */
export function createProcessScopedDirectory(
  parent: string,
  prefix: string,
  options: ICreateProcessScopedDirectoryOptions = {},
): IProcessScopedDirectory {
  if (options.prepareParent !== false) ensureOwnerOnlyDirectory(parent);
  const path = mkdtempSync(join(parent, `${prefix}${process.pid}-`));
  try {
    ensureOwnerOnlyDirectory(path);
    const marker = publishMarker(join(path, PROCESS_OWNER_RECORD_NAME));
    if (marker === undefined) throw new Error('A new process-scoped folder already has an owner.');
    let removed = false;
    return Object.freeze({
      path,
      remove: (): void => {
        if (removed) return;
        removeContents(path);
        marker.release();
        removeEmptied(path);
        removed = true;
      },
    });
  } catch (error) {
    // A folder without its owner's marker would never be swept; it must not be left behind.
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
}

/** A process-scoped folder as found. */
export interface IProcessScopedDirectoryEntry {
  readonly name: string;
  readonly path: string;
  /** Who owns it, as its marker tells; one without a marker has an owner nobody can read. */
  readonly holder: IProcessMarkerHolder;
}

/**
 * The real directories owned by this account under `parent` whose names have the exact scoped form
 * for `prefix`; a symbolic link, another account's directory, a file and every other name are left
 * out.
 */
function* scopedDirectories(
  parent: string,
  prefix: string,
): Generator<{ readonly name: string; readonly path: string }> {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return; // allow-fallback: no parent yet means nothing was ever created under it.
  }
  const scoped = new RegExp(`^${escapePattern(prefix)}\\d{1,10}-${RANDOM_SUFFIX}$`, 'u');
  for (const name of names) {
    if (!scoped.test(name)) continue;
    const path = join(parent, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isDirectory()) continue;
      if (process.getuid !== undefined && stat.uid !== process.getuid()) continue;
    } catch {
      continue; // allow-fallback: a directory removed meanwhile is simply not there.
    }
    yield { name, path };
  }
}

/**
 * The folders under `parent` that `createProcessScopedDirectory(parent, prefix)` made, each with who
 * owns it. Considers exactly what the sweep considers and removes nothing; a host that must not act
 * while another owner runs reads `alive` and `unknown` as the two different answers they are.
 */
export function inspectProcessScopedDirectories(
  parent: string,
  prefix: string,
): readonly IProcessScopedDirectoryEntry[] {
  const entries: IProcessScopedDirectoryEntry[] = [];
  for (const { name, path } of scopedDirectories(parent, prefix)) {
    const look = lookAtMarker(join(path, PROCESS_OWNER_RECORD_NAME));
    const holder: IProcessMarkerHolder =
      look.state === 'absent' ? { self: false, liveness: 'unknown' } : holderFound(look);
    entries.push({ name, path, holder });
  }
  return entries;
}

/**
 * Removes the folders under `parent` that `createProcessScopedDirectory(parent, prefix)` made for an
 * owner that is gone. Returns the names removed. One whose owner is alive or unknown, or that has no
 * marker, is left alone; one that cannot be removed is skipped and retried by the next start.
 */
export function sweepStaleProcessScopedDirectories(
  parent: string,
  prefix: string,
): readonly string[] {
  const removed: string[] = [];
  for (const { name, path } of scopedDirectories(parent, prefix)) {
    try {
      const marker = join(path, PROCESS_OWNER_RECORD_NAME);
      const look = lookAtMarker(marker);
      if (look.state !== 'free') continue;
      if (look.holder.liveness !== 'gone') {
        look.file.close();
        continue;
      }
      try {
        removeContents(path);
      } catch (error) {
        look.file.close();
        throw error;
      }
      removeFreeMarker(marker, look.file);
      removeEmptied(path);
      removed.push(name);
    } catch {
      // allow-fallback: one folder that cannot be removed must not stop the others or the start.
    }
  }
  return removed;
}
