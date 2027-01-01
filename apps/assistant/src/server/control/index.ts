/** A person alone can start a private tab. Only its opaque shutdown reference is durable. */
import { dayOf, numberOf, textOf, within } from '@robota-sdk/service-kit';

import {
  REMOTE_MS,
  REMOTE_STARTS_PER_DAY,
  UUID,
  readingSelection,
  remoteAddress,
  type TReadingSelection,
  type TRemoteAnswer,
} from '../../shared/remote-browser';
import { readingURL, type IReadingDetails } from '../../shared/requested-site';
import type { ICore } from '../person/core';
import { refuse, type IFeature, type IRouteInput } from '../person/feature';
import type { IHost, IThread } from '../person/ports';
import { createScreen, screenAction } from './screen';

const RETRY_MS = 10_000;
const CLOSE_MS = 6_000;
// Keep stop-before-start markers for the lifetime of the login. A full list denies new
// starts until the next login instead of evicting markers and reviving cancelled requests.
const MAX_REQUESTS = 512;
const TABLES = [
  [
    `CREATE TABLE remote_used (session TEXT NOT NULL, control TEXT NOT NULL,
    PRIMARY KEY(session,control)) WITHOUT ROWID`,
    `CREATE TABLE remote_tab (one INTEGER PRIMARY KEY CHECK(one=1), owner TEXT NOT NULL,
    session TEXT NOT NULL, control TEXT NOT NULL, provider TEXT, due INTEGER NOT NULL,
    stopping INTEGER NOT NULL DEFAULT 0)`,
  ],
];

interface IKey {
  session: string;
  control: string;
}

interface IReviewedDate {
  pos: number;
  id: string;
  gender?: IReadingDetails['gender'];
}

export function createControl(core: ICore, host: IHost, birthFor: IThread['readingBirthAt']) {
  const { sql } = core;
  const browser = host.remoteBrowser;
  let leaving = false;
  let screen: ReturnType<typeof createScreen> | undefined;
  let acquiring: IKey | undefined;
  let closing: Promise<boolean> | undefined;

  const held = () => sql.all('SELECT * FROM remote_tab')[0];
  const owns = (key: IKey) => {
    const row = held();
    return row && row['session'] === key.session && row['control'] === key.control
      ? row
      : undefined;
  };
  function remember({ session, control }: IKey): boolean {
    if (sql.all('SELECT 1 FROM remote_used WHERE session=? AND control=?', session, control).length)
      return false;
    const count = sql.all('SELECT count(*) AS n FROM remote_used WHERE session=?', session)[0];
    if (!count || numberOf(count, 'n') >= MAX_REQUESTS) return false;
    sql.run('INSERT INTO remote_used VALUES (?,?)', session, control);
    return true;
  }

  // The due time is also the retry alarm. Keep the reference until confirmed closed,
  // even when a stop, an alarm and a sign-out overlap or the object restarts.
  function invalidate(): void {
    screen?.clear();
    screen = undefined;
    core.change(() => sql.run('UPDATE remote_tab SET stopping=1, due=?', core.now() + RETRY_MS));
  }
  async function finish(): Promise<boolean> {
    const row = held();
    if (!row) return true;
    if (!row['stopping']) return false;
    const provider = textOf(row, 'provider');
    if (provider) {
      if (!browser) return false;
      try {
        await within(CLOSE_MS, browser.close(provider));
      } catch {
        return false;
      }
    } else if (acquiring) return false;
    // A late reply from a previous attempt can never remove a successor.
    core.change(() =>
      sql.run(
        'DELETE FROM remote_tab WHERE session=? AND control=? AND stopping=1',
        textOf(row, 'session'),
        textOf(row, 'control'),
      ),
    );
    return true;
  }
  function close() {
    closing ??= finish().finally(() => {
      closing = undefined;
    });
    return closing;
  }
  function stopSoon(): void {
    invalidate();
    core.beside('close private browser', async () => {
      await close();
    });
  }

  // Desk requests normal browsing. The project can narrow it, but an older one-host
  // review must never acquire additional access after a platform or client update.
  async function reviewedNetwork(): Promise<'origin' | 'web' | undefined> {
    const { network } = await within(6_000, host.platform.remoteBrowserNetwork());
    if (network === 'origin') return 'origin';
    if (network === 'application' || network === 'web') return 'web';
    return undefined;
  }

  async function open(
    key: IKey,
    url: URL,
    webReviewed: boolean,
    reading?: IReviewedDate,
  ): Promise<TRemoteAnswer> {
    const owner = host.person();
    if (leaving || !owner || !browser || !host.sessionCurrent) return { status: 'unavailable' };
    const expires = core.now() + REMOTE_MS;
    const reserved = core.change(() => {
      if (!remember(key)) return 'closed';
      if (held() || closing) return 'busy';
      sql.run(
        'INSERT INTO remote_tab(one,owner,session,control,due) VALUES (1,?,?,?,?)',
        owner,
        key.session,
        key.control,
        expires,
      );
      return 'ready';
    });
    if (reserved !== 'ready') return { status: reserved };
    function current(): boolean {
      if (leaving) return false;
      const row = owns(key);
      return (
        !!row &&
        !row['stopping'] &&
        owner === host.person() &&
        owner === row['owner'] &&
        expires > core.now()
      );
    }
    let issued = false;
    acquiring = key;
    try {
      // A one-use start binds both the exact public destination and the displayed assistant card.
      // Never accept a caller-supplied form value or send a date in a URL.
      const birth = reading && birthFor(reading.pos, reading.id);
      const eligible = () => {
        if (!current() || !reading || !birth) return false;
        if (reading.gender && birth.gender && birth.gender !== reading.gender) return false;
        const latest = birthFor(reading.pos, reading.id);
        return (
          latest?.date === birth.date &&
          latest.slot === birth.slot &&
          latest.gender === birth.gender
        );
      };
      if (!(await host.sessionCurrent(key.session)) || !current()) return { status: 'closed' };
      if (reading && !eligible()) return { status: 'closed' };
      const access = webReviewed ? await reviewedNetwork() : 'origin';
      if (!current()) return { status: 'closed' };
      if (!access) return { status: 'unavailable' };
      // The held row serializes starts for this person while the directory reserves capacity.
      // A shared denial must not debit the person. Never spend yesterday's grant after midnight.
      const day = dayOf(core.now());
      if (core.today('remoteBrowsers') >= REMOTE_STARTS_PER_DAY)
        return { status: 'limit', scope: 'person' };
      if (!(await host.service.take('remoteBrowsers')))
        return { status: 'limit', scope: 'service' };
      if (!current() || !(await host.sessionCurrent(key.session)) || !current())
        return { status: 'closed' };
      if (dayOf(core.now()) !== day) return { status: 'unavailable' };
      // Count the attempt before acquisition because a lost reply may still leave a running tab.
      if (!core.change(() => core.takeToday('remoteBrowsers', REMOTE_STARTS_PER_DAY)))
        return { status: 'limit', scope: 'person' };
      const id = await browser.acquire(url, access);
      if (!owns(key)) {
        // The object was replaced while acquiring. No viewer was ever created.
        await within(CLOSE_MS, browser.close(id));
        return { status: 'closed' };
      }
      core.change(() =>
        sql.run(
          'UPDATE remote_tab SET provider=? WHERE session=? AND control=?',
          id,
          key.session,
          key.control,
        ),
      );
      if (acquiring === key) acquiring = undefined;
      // Check the project again before sending a URL to a browser without a hostname filter.
      if (current() && access === 'web' && (await reviewedNetwork()) !== 'web')
        return { status: 'unavailable' };
      // A reservation can outlive the sign-in while a new browser starts. The URL has
      // not left Desk yet, so check the directory before disclosing the destination.
      if (!current() || !(await host.sessionCurrent(key.session)) || !current())
        return { status: 'closed' };
      const viewer = await browser.view(id, url);
      if (!current() || !(await host.sessionCurrent(key.session)) || !current())
        return { status: 'closed' };
      let prefill: TReadingSelection | undefined;
      if (reading) {
        if (!birth || !eligible()) return { status: 'closed' };
        const authorize = async () =>
          eligible() && !!(await host.sessionCurrent?.(key.session)) && eligible();
        // An older date-only button cannot authorize additional fields.
        const details: [] | [IReadingDetails] = reading.gender
          ? [{ gender: reading.gender, ...(birth.slot !== undefined ? { slot: birth.slot } : {}) }]
          : [];
        const selection = await browser.fillReadingDate?.(
          id,
          birth.date,
          authorize,
          eligible,
          ...details,
        );
        if (!(await authorize()) || !eligible()) return { status: 'closed' };
        prefill = readingSelection(selection);
      }
      // A restart retains only the shutdown reference. Resuming visual access needs
      // a newly issued, authenticated viewer for which the exact target is known.
      screen = createScreen(core, host, browser, {
        ...key,
        provider: id,
        reading: url.href === readingURL().href,
        held: () => current() && owns(key)?.['provider'] === id,
        revoke: stopSoon,
      });
      issued = true;
      return {
        status: 'open',
        viewer,
        remainingMs: expires - core.now(),
        ...(prefill ? { prefill } : {}),
      };
    } catch {
      // Provider failures can contain signed addresses. Do not send them to the route logger.
      return { status: 'unavailable' };
    } finally {
      if (acquiring === key) acquiring = undefined;
      if (!issued && owns(key)) {
        invalidate();
        await close();
      }
    }
  }

  async function handle({
    body,
    session,
    query,
  }: IRouteInput<'POST /remote-browser'>): Promise<TRemoteAnswer> {
    if (!session) return refuse('signed_out');
    const action = body['action'];
    const control = body['control'];
    if (typeof control !== 'string' || !UUID.test(control) || Object.keys(query).length)
      return refuse('invalid');
    const key = { session, control };
    if (action === 'start') {
      const url = remoteAddress(body['url']) ?? refuse('invalid');
      const fields = Object.keys(body).length;
      if (fields === 3) return open(key, url, false);
      if (body['network'] !== 'web') return refuse('invalid');
      if (fields === 4) return open(key, url, true);
      const pos = body['readingAt'];
      const id = body['readingId'];
      const gender = body['readingGender'];
      if (gender !== undefined && gender !== 'male' && gender !== 'female')
        return refuse('invalid');
      if (
        fields !== (gender ? 7 : 6) ||
        url.href !== readingURL().href ||
        typeof pos !== 'number' ||
        !Number.isSafeInteger(pos) ||
        pos <= 0 ||
        typeof id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/u.test(id)
      )
        return refuse('invalid');
      return open(key, url, true, { pos, id, ...(gender ? { gender } : {}) });
    }
    if (action !== 'stop') {
      const request = screenAction(body, control);
      return screen ? screen.act(request, session) : { status: 'closed' };
    }
    if (Object.keys(body).length !== 2) return refuse('invalid');
    core.change(() => remember(key));
    if (!owns(key)) return { status: 'closed' };
    invalidate();
    return { status: (await close()) ? 'closed' : 'unavailable' };
  }

  const feature = {
    name: 'control',
    tables: TABLES,
    routes: { 'POST /remote-browser': handle },
    wakeAt() {
      const row = held();
      return row ? numberOf(row, 'due') : undefined;
    },
    onWake: stopSoon,
  } satisfies IFeature;
  return {
    feature,
    sessionEnded(session: string) {
      sql.run('DELETE FROM remote_used WHERE session=?', session);
      if (held()?.['session'] === session) stopSoon();
    },
    async leave() {
      leaving = true;
      if (!held()) return true;
      invalidate();
      return close();
    },
  };
}
