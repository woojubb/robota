// What a delivery reads from the live site before it changes anything: whether it answers, and the schema
// its store is at.
import { schemaOfHealth } from '@robota-sdk/service-kit/delivery';

const REQUEST_TIMEOUT_MS = 30_000;
/** A resolver that was told there is no such name remembers it for a while after the name is made. */
const NEW_NAME_WAIT_MS = 300_000;

/** What the health route says, or `undefined` when nothing answers at the address at all. */
async function healthOf(site) {
  let response;
  try {
    response = await fetch(`${site}/api/health`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return undefined;
  }
  return response.json().catch(() => null);
}

/**
 * The schema of the live store, if the site names one, and how to wait for the delivered version with
 * `waitForSchema`. Throws when only the address the service had before answers: the delivery would lead people
 * from there to a name that does not exist, and could not read the schema it must not go behind.
 */
export async function readLive(site, former) {
  const health = await healthOf(site);
  if (health !== undefined) return { schema: schemaOfHealth(health), wait: {} };
  if (former && (await healthOf(former)) !== undefined)
    throw new Error(
      `${site} does not answer and ${former} does: attach the new address to the live Worker first, then deliver (docs/README.md, "Giving the service a new address")`,
    );
  return { schema: undefined, wait: { within: NEW_NAME_WAIT_MS } };
}
