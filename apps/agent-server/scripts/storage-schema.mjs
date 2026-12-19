/** The older SQLite adapter used the record version for storage metadata. */
export function storageSchemaVersion(source) {
  const declared = /\bconst STORAGE_SCHEMA_VERSION = (\d+)\s*;/u.exec(source)?.[1];
  if (declared !== undefined) return Number(declared);
  if (source.includes('RECORD_SCHEMA_VERSION')) return 1;
  throw new Error("Cannot identify this commit's SQLite storage schema version");
}

/** A deployed store cannot be opened by a binary with older storage metadata. */
export const canDeliverStorage = (liveSource, targetSource) =>
  storageSchemaVersion(targetSource) >= storageSchemaVersion(liveSource);
