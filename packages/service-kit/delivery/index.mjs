// What the delivery of a service has to know about its one store: the version a commit would write, the
// version the live site holds, whether going from one to the other would take the store back, and when the
// new version answers. Plain JavaScript, so a delivery runs it as it is.

const REQUEST_TIMEOUT_MS = 30_000;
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

/** Asks the live site, which may answer an error for a moment while its data object adopts a delivery. */
export async function askSite(site, path, init) {
  try {
    const response = await fetch(site + path, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...init,
    });
    return { status: response.status, body: await response.json() };
  } catch {
    // No answer, or one that is not the service's own: the same as an error for a moment.
    return { status: 503, body: {} };
  }
}

/**
 * Resolves once the site answers with the schema that was delivered. When a delivery keeps the schema, the
 * version before it may still be the one that answers.
 */
export async function waitForSchema(
  site,
  schema,
  { every = 2_000, within = ADOPT_TIMEOUT_MS } = {},
) {
  const deadline = Date.now() + within;
  for (;;) {
    const { body } = await askSite(site, '/api/health');
    if (body?.ok === true && schemaOfHealth(body) === schema) return;
    if (Date.now() >= deadline)
      throw new Error(`${site} does not answer with schema ${schema}: ${JSON.stringify(body)}`);
    await pause(every);
  }
}
