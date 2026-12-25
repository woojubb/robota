// What a delivery asks the live site as a visitor would: one question to the guide agent, when the live page
// names one (GUIDE_AGENTS), which must end `done` with a reply that is not empty. While the data object adopts a deployment it may answer an error for a moment, which a visitor's page meets by asking
// again; so does this.
import { randomBytes } from 'node:crypto';

import { askSite, fetchSite } from '@robota-sdk/service-kit/delivery';

const TURN_TIMEOUT_MS = 180_000;
/** Refusals of a service that works and only has no room now, such as a day used up. */
const NO_ROOM = [
  'agent_daily_limit',
  'visitor_daily_limit',
  'service_daily_limit',
  'busy',
  'rate_limited',
];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves to `answered`, or to the code of a refusal for want of room; throws when nobody can be answered. */
export async function askGuide(
  site,
  slug,
  { every = 2_000, within = TURN_TIMEOUT_MS, now = Date.now, sleep = pause } = {},
) {
  const deadline = now() + within;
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
      ? await askSite(site, `/api/turns/${id}?wait=20`)
      : await askSite(site, `/api/public/${slug}/messages`, said);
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
    if (now() >= deadline)
      throw new Error(
        `the guide agent did not answer in time, with ${errors} errors: ${refused ?? body.status ?? status}`,
      );
    if (status >= 500 || tooOften) await sleep(every);
  }
}

/** Resolves to what was seen; throws when a visitor could not be answered. `times` as for `askGuide`. */
export async function checkLive(site, times) {
  const page = await (await fetchSite(`${site}/`)).text();
  const guides = /<meta name="desk-guide" content="([^"]*)"/u.exec(page)?.[1]?.split(' ') ?? [];
  const slug = (guides.find((entry) => entry.startsWith('en:')) ?? guides[0])?.split(':')[1];
  if (!slug) return 'healthy; no guide agent is set, so no visitor turn ran';
  const answer = await askGuide(site, slug, times);
  return answer.startsWith('answered')
    ? `a visitor turn with the guide agent was ${answer}`
    : `the service answered, but no turn could run (${answer})`;
}
