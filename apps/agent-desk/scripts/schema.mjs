// What a delivery needs to know about the store's schema: the version a commit would write, the version
// the live site holds, and whether going from one to the other would take the store back.

/** The version the source of the store declares in its one exported constant. */
export function schemaOfSource(source) {
  const found = /export const SCHEMA_VERSION = (\d+);/u.exec(source)?.[1];
  if (found === undefined) throw new Error('The store source names no SCHEMA_VERSION');
  return Number(found);
}

/** The version in the live health answer, or `undefined` when it names none (an older version). */
export function schemaOfHealth(body) {
  const schema = body?.schema;
  return Number.isInteger(schema) ? schema : undefined;
}

/** Why a delivery must not go on, or `undefined` when it may: the commit's schema is older than the live one. */
export function schemaRefusal(live, commit) {
  if (live === undefined || commit >= live) return undefined;
  return `the live store is at schema ${live} and this commit writes ${commit}; deliver a commit that is not older`;
}
