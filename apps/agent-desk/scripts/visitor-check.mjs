// What a delivery looks at on the live site: that the new version answers, and one visitor's question to the
// guide agent. While the data object adopts a deployment it may answer an error for a moment, which a
// visitor's page meets by asking again; so does this.
import { randomBytes } from 'node:crypto';

import { schemaOfHealth } from './schema.mjs';

const REQUEST_TIMEOUT_MS = 30_000;
const TURN_TIMEOUT_MS = 180_000;
const ADOPT_TIMEOUT_MS = 60_000;
/** Refusals of a service that works and only has no room now, such as a day used up. */
const NO_ROOM = [
  'agent_daily_limit',
  'visitor_daily_limit',
  'service_daily_limit',
  'busy',
  'rate_limited',
];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ask(site, path, init) {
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
    const { body } = await ask(site, '/api/health');
    if (body?.ok === true && schemaOfHealth(body) === schema) return;
    if (Date.now() >= deadline)
      throw new Error(`${site} does not answer with schema ${schema}: ${JSON.stringify(body)}`);
    await pause(every);
  }
}

/** Resolves to `answered`, or to the code of a refusal for want of room; throws when nobody can be answered. */
export async function askGuide(site, slug, { every = 2_000, within = TURN_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + within;
  const said = {
    method: 'POST',
    // A browser sends the origin of its own page; this stands in for one.
    headers: {
      'content-type': 'application/json',
      origin: site,
      'sec-fetch-site': 'same-origin',
    },
    // Sent again under the same id, it is the same question.
    body: JSON.stringify({
      turnId: randomBytes(16).toString('base64url'),
      text: 'Reply with a short greeting.',
    }),
  };
  let id;
  let errors = 0;
  for (;;) {
    const { status, body } = id
      ? await ask(site, `/api/turns/${id}?wait=20`)
      : await ask(site, `/api/public/${slug}/messages`, said);
    id ??= body.id;
    if (status >= 500) errors += 1;
    if (body.status === 'done' && body.reply?.trim())
      return errors ? `answered after ${errors} errors` : 'answered';
    // The day can also end while the question is being answered.
    if (body.status === 'failed' && NO_ROOM.includes(body.error)) return body.error;
    if (body.status && body.status !== 'working')
      throw new Error(`the guide agent's turn ended ${body.status} ${body.error ?? ''}`);
    const refused = body.status ? undefined : body.error?.code;
    // Asking again and again meets the limit of a minute by itself: that is no sign of a service that works.
    const tooOften = refused === 'rate_limited' && errors > 0;
    if (NO_ROOM.includes(refused) && !tooOften) return refused;
    if (status < 500 && !body.status && !tooOften)
      throw new Error(`the guide agent refused: ${refused}`);
    if (Date.now() >= deadline)
      throw new Error(
        `the guide agent did not answer in time, with ${errors} errors: ${refused ?? body.status ?? status}`,
      );
    if (status >= 500 || tooOften) await pause(every);
  }
}
