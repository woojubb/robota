/**
 * Markers and process-scoped folders as another process or machine left them, for tests of a store
 * or a command that meets one. Each is a real file with a real record, and a held one carries a real
 * lock: a lock belongs to the open file, not to the process, so a hold taken here stands in the way
 * exactly as another process's would, and the markers of this process do not count it as their own.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { linkMarker, writeUnpublishedMarker } from '../marker-file.js';
import { PROCESS_MARKER_SUFFIX } from '../process-markers.js';
import { PROCESS_OWNER_RECORD_NAME } from '../process-scoped-directory.js';

import type { IMarkerRecord } from '../marker-file.js';

/**
 * What the record states instead of this process on this machine and kernel. Left as it is, a marker
 * nobody holds reads `gone`; another `hostname` and `bootId` make it another machine's (`unknown`),
 * another `bootId` alone an earlier boot of this machine (`gone`), another `device` a filesystem
 * whose locks are not visible here (`unknown`).
 */
export type TProcessMarkerRecordFields = Partial<IMarkerRecord>;

/** A marker held as another process holds it. */
export interface IHeldProcessMarker {
  readonly path: string;
  /** Ends the hold as a killed process does: the lock is dropped and the file stays. */
  abandon(): void;
}

function holdAt(path: string, fields: TProcessMarkerRecordFields): IHeldProcessMarker {
  const unpublished = writeUnpublishedMarker(path, fields);
  if (!linkMarker(unpublished, path)) throw new Error(`Something already stands at ${path}.`);
  return { path, abandon: () => unpublished.file.close() };
}

/** Holds `<directory>/<name>.owner` as another process would, until `abandon()`. */
export function holdProcessMarker(
  directory: string,
  name: string,
  fields: TProcessMarkerRecordFields = {},
): IHeldProcessMarker {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return holdAt(join(directory, `${name}${PROCESS_MARKER_SUFFIX}`), fields);
}

/** Leaves `<directory>/<name>.owner` with nobody holding it. Returns its path. */
export function leaveProcessMarker(
  directory: string,
  name: string,
  fields: TProcessMarkerRecordFields = {},
): string {
  const held = holdProcessMarker(directory, name, fields);
  held.abandon();
  return held.path;
}

/**
 * Leaves `<parent>/<prefix><pid>-<suffix>` as a run that ended left it, with its owner's marker and
 * some content, creating `parent` if needed. Returns the folder.
 */
export function leaveProcessScopedDirectory(
  parent: string,
  prefix: string,
  fields: TProcessMarkerRecordFields = {},
  suffix = 'abc123',
): string {
  const held = holdProcessScopedDirectory(parent, prefix, fields, suffix);
  held.abandon();
  return held.path;
}

/** Like {@link leaveProcessScopedDirectory}, with the owner's marker held until `abandon()`. */
export function holdProcessScopedDirectory(
  parent: string,
  prefix: string,
  fields: TProcessMarkerRecordFields = {},
  suffix = 'abc123',
): IHeldProcessMarker {
  const pid = fields.pid ?? 2_147_000_000;
  const directory = join(parent, `${prefix}${pid}-${suffix}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const held = holdAt(join(directory, PROCESS_OWNER_RECORD_NAME), { pid, ...fields });
  writeFileSync(join(directory, 'content.txt'), 'conversation content');
  return { path: directory, abandon: held.abandon };
}
