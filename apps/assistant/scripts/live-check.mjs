// Delivery verifies the web build and health without signing in. With CHECK_TOKEN it also checks a
// conversation and a reminder on the service clock using an account made for that check.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { askSite, fetchSite } from '@robota-sdk/service-kit/delivery';

const ANSWER_TIMEOUT_MS = 180_000;
/** How late a reminder may stand there. */
const LATE_MS = 60_000;
/** The earliest a reminder is set for: an entry is kept by the minute. */
const AHEAD_MS = 20_000;
const MINUTE_MS = 60_000;
/** Refusals of a service that works and only has no room now. */
const NO_ROOM = ['person_daily_limit', 'service_daily_limit', 'rate_limited'];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// An unchanged store schema can still serve an old conversation UI. Only the local build names files.
const readWeb = (name) => readFileSync(new URL(`../dist/web/${name}`, import.meta.url));

export async function waitForApp(site, { read = readWeb, attempts = 30, every = 2_000 } = {}) {
  const html = read('index.html');
  const files = new Map([['/app', html]]);
  let entry = false;
  let style = false;
  for (const [, attr, path] of html.toString().matchAll(/(src|href)="([^"]+\.(?:js|css))"/gu)) {
    if (!/^\/assets\/[\w-]+\.(?:js|css)$/u.test(path) || !path.includes('-'))
      throw new Error('Unexpected asset path in the Desk build');
    entry ||= attr === 'src' && path.endsWith('.js');
    style ||= attr === 'href' && path.endsWith('.css');
    files.set(path, read(path.slice(1)));
  }
  if (!entry || !style) throw new Error('Missing script or stylesheet in the Desk build');

  const signal = AbortSignal.timeout(60_000);
  let pending;
  for (let round = 0; round < attempts; round++) {
    for (const [path, bytes] of files) {
      pending = path;
      const answer = await fetchSite(site + path, { signal, redirect: 'error' });
      if (answer.status !== 200) {
        await answer.body?.cancel();
        break;
      }
      if (!bytes.equals(Buffer.from(await answer.arrayBuffer()))) break;
      pending = undefined;
    }
    if (!pending) return;
    if (round + 1 < attempts) await pause(every);
  }
  throw new Error(`Desk delivery could not verify ${pending}`);
}

/**
 * Whether a health answer is the assistant's. Only the assistant counts who is late: the visitor service,
 * which had the hostname before, has a store of its own.
 */
export const isAssistant = (health) => Number.isInteger(health?.late);

/** The wall clock of a zone at a moment: what an entry is made with. */
export function wallClock(at, zone) {
  const part = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  return { date: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}` };
}

/** The next full minute that is not too near. */
export const reminderMoment = (now) => Math.ceil((now + AHEAD_MS) / MINUTE_MS) * MINUTE_MS;

async function openSession(site, token) {
  const response = await fetchSite(`${site}/api/check/session`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0];
  if (!response.ok || !cookie) throw new Error(`no check session: ${response.status}`);
  return cookie;
}

/** Resolves to what was seen; a required answer cannot be replaced by health or a full day. */
export async function checkLive(site, token, { every = 1_000, requireAnswer = false } = {}) {
  const health = await askSite(site, '/api/health');
  if (health.body?.ok !== true) throw new Error(`health answers ${health.status}`);
  if (!isAssistant(health.body)) throw new Error(`another service answers at ${site}`);
  if (!token) {
    if (requireAnswer) throw new Error('a check token is required for a live answer');
    return 'healthy; without a check token nothing was said. Live chat search, weather and temporary search not exercised.';
  }

  const cookie = await openSession(site, token);
  // Every request after the first names whose page is asking.
  let person;
  const ask = async (method, path, body) => {
    const answer = await askSite(site, `/api/me${path}`, {
      method,
      headers: {
        cookie,
        // A browser sends the origin of its own page; this stands in for one.
        origin: site,
        'sec-fetch-site': 'same-origin',
        ...(person ? { 'x-assistant-person': person } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (answer.status >= 400 && answer.status < 500)
      throw new Error(`${method} ${path} was refused: ${answer.body?.error?.code}`);
    return answer;
  };
  /** Reads what changes until something is found there. */
  const until = async (after, deadline, find, what) => {
    let rev = after;
    for (;;) {
      const { status, body } = await ask('GET', `/changes?after=${rev}&wait=20`);
      if (status < 400) {
        const found = find(body);
        if (found !== undefined) return found;
        rev = body.rev;
      } else await pause(every);
      if (Date.now() >= deadline) throw new Error(`${what} did not come in time`);
    }
  };

  const start = await ask('GET', '/start');
  if (start.status >= 400) throw new Error(`the conversation does not open: ${start.status}`);
  const { profile, rev } = start.body;
  person = start.body.person;
  const name = randomBytes(6).toString('hex');

  const at = reminderMoment(Date.now());
  const title = `Check ${name}`;
  const { body: made } = await ask('POST', '/agenda', {
    kind: 'remind',
    title,
    ...wallClock(at, profile.zone),
  });
  const id = made?.entry?.id;
  if (!id) throw new Error('the reminder was not kept');

  const said = `check-${name}`;
  const text = 'Reply with a short greeting.';
  await ask('POST', '/messages', { id: said, text, at: new Date().toISOString() });
  let checkTurn;
  let told;
  const reminded = (items) =>
    (told ??= items.find(
      (item) =>
        item.cause === 'reminder' &&
        item.cards?.some((card) => card.kind === 'entry' && card.entry.id === id),
    ));
  const answered = await until(
    rev,
    Date.now() + ANSWER_TIMEOUT_MS,
    ({ items, turn: current }) => {
      reminded(items);
      const checkMessage = items.find((item) => item.id === said && item.who === 'person');
      if (checkMessage?.turn) checkTurn = checkMessage.turn;
      const answer = items.find(
        (item) =>
          checkTurn &&
          item.cause === 'answer' &&
          item.turn === checkTurn &&
          item.text.trim() !== '',
      );
      if (answer) return 'answered';
      if (!checkTurn || current?.id !== checkTurn) return undefined;
      if (NO_ROOM.includes(current.reason)) return current.reason;
      if (current.state === 'failed') throw new Error(`the answer failed: ${current.reason}`);
      return undefined;
    },
    'the answer',
  );
  if (!told) await until(rev, at + LATE_MS, ({ items }) => reminded(items), 'the reminder');
  const late = Math.max(0, Math.round((Date.parse(told.at) - at) / 1_000));
  await ask('DELETE', `/agenda/${id}`);
  if (requireAnswer && answered !== 'answered')
    throw new Error(`the live answer did not arrive: ${answered}`);
  const search = start.body.temporarySearch === true ? 'enabled' : 'disabled';
  return (
    `${answered === 'answered' ? 'answered' : `no room for an answer (${answered})`}; a reminder came ${late} s after its time. ` +
    `Temporary search ${search}. Live chat search, weather and temporary search not exercised.`
  );
}
