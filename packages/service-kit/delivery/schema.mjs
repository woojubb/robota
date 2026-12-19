// What a delivery has to know about the one store of a service: the version a commit would write, the version
// the live site holds, whether going from one to the other would take the store back, and when the new version
// answers.
import { askSite } from './site.mjs';

const ADOPT_TIMEOUT_MS = 60_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * Resolves once the site answers with the schema that was delivered. When a delivery keeps the schema, the
 * version before it may still be the one that answers.
 */
export async function waitForSchema(
  site,
  schema,
  { every = 2_000, within = ADOPT_TIMEOUT_MS, lookup } = {},
) {
  const deadline = Date.now() + within;
  for (;;) {
    const { body } = await askSite(site, '/api/health', undefined, lookup);
    if (body?.ok === true && schemaOfHealth(body) === schema) return;
    if (Date.now() >= deadline)
      throw new Error(`${site} does not answer with schema ${schema}: ${JSON.stringify(body)}`);
    await pause(every);
  }
}
