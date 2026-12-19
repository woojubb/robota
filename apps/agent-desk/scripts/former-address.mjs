// Whether the hostname this service had before has somebody else to answer at it. Delivering the service lets
// go of that hostname, and links, buttons and pictures given out with it would lead nowhere.
const REQUEST_TIMEOUT_MS = 30_000;
const TRIES = 3;

async function embedScriptAt(former) {
  try {
    const { status, headers } = await fetch(`${former}/embed.js`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const location = headers.get('location');
    return { location, said: `answers ${status}${location ? ` and leads to ${location}` : ''}` };
  } catch {
    return { said: 'does not answer' };
  }
}

/** Throws unless the former address leads the embed script to this one, as only its new service does. */
export async function checkFormerAddress(former, site, { every = 5_000 } = {}) {
  let script = await embedScriptAt(former);
  for (let tries = 1; tries < TRIES && script.location !== `${site}/embed.js`; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, every));
    script = await embedScriptAt(former);
  }
  if (script.location === `${site}/embed.js`) return;
  throw new Error(
    `${former}/embed.js ${script.said} instead of leading to ${site}/embed.js, so the assistant does not have that hostname, and after this delivery nobody would answer there. Deliver the assistant first (apps/assistant/docs/README.md, "Opening")`,
  );
}
