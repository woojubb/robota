// One question to the guide agent of the service on top of the hosted server, asked as a visitor's browser
// asks it, through that service's public routes. Resolves to `answered`, or to the code of a refusal for
// want of room, and throws when people cannot be answered.
import { randomBytes } from 'node:crypto';

const TURN_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;
const READ_AGAIN_MS = 1_000;
/** Refusals of a service that works and only has no room now, such as a day used up. */
const NO_ROOM = [
  'agent_daily_limit',
  'service_daily_limit',
  'visitor_daily_limit',
  'busy',
  'rate_limited',
];

export async function checkGuide(site) {
  const ask = (path, init) =>
    fetch(site + path, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });
  const page = await (await ask('/')).text();
  const guides = /<meta name="desk-guide" content="([^"]*)"/u.exec(page)?.[1]?.split(' ') ?? [];
  const slug = (guides.find((entry) => entry.startsWith('en:')) ?? guides[0])?.split(':')[1];
  if (!slug) throw new Error(`${site} names no guide agent`);
  const said = await ask(`/api/public/${slug}/messages`, {
    method: 'POST',
    // A browser sends the origin of its own page; this stands in for one.
    headers: {
      'content-type': 'application/json',
      origin: site,
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify({
      turnId: randomBytes(16).toString('base64url'),
      text: 'Reply with a short greeting.',
    }),
  });
  let turn = await said.json().catch(() => ({}));
  if (!said.ok) {
    if (NO_ROOM.includes(turn.error?.code)) return turn.error.code;
    throw new Error(`it refused: ${said.status} ${turn.error?.code ?? ''}`);
  }
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  const { id } = turn;
  while (turn.status === 'working' && Date.now() < deadline) {
    const read = await ask(`/api/turns/${id}?wait=20`);
    // While the service adopts a delivery it answers an error for a moment; the question goes on.
    if (read.status >= 500) await new Promise((resolve) => setTimeout(resolve, READ_AGAIN_MS));
    else turn = await read.json();
  }
  if (turn.status !== 'done' && NO_ROOM.includes(turn.error)) return turn.error;
  if (turn.status !== 'done' || !turn.reply?.trim())
    throw new Error(`its turn ended ${turn.status} ${turn.error ?? ''}`);
  return 'answered';
}
