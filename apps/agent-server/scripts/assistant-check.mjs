// Whether people get from the assistant what they set a time for. Its health route says how many wait for
// something that is overdue. Throws, in words for whoever reads the incident, when somebody waits or when
// nobody can tell.
const REQUEST_TIMEOUT_MS = 30_000;
const TRIES = 3;

async function healthOf(site) {
  try {
    const response = await fetch(`${site}/api/health`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { said: response.status, body: await response.json().catch(() => undefined) };
  } catch {
    return { said: 'no answer' };
  }
}

export async function checkAssistant(site, { every = 5_000 } = {}) {
  let health = await healthOf(site);
  // While it adopts a delivery it answers an error for a moment.
  for (let tries = 1; tries < TRIES && health.body?.ok !== true; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, every));
    health = await healthOf(site);
  }
  const { said, body } = health;
  if (body?.ok !== true)
    throw new Error(
      `it is not well, so people may not be told what they set a time for (health: ${said})`,
    );
  if (!Number.isInteger(body.late))
    throw new Error('another service answers at its address, so nobody reaches it');
  if (body.late > 0)
    throw new Error(
      `${body.late === 1 ? '1 person waits' : `${body.late} people wait`} for something that is overdue, such as a reminder. Where to look: apps/assistant/docs/README.md, "Operate"`,
    );
  return 'it is well, and nobody waits';
}
