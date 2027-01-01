import { nodeSql } from '@robota-sdk/service-kit/testing/node';
import type { IRunDeletionView } from '@robota-sdk/agent-platform/client';
import { describe, expect, it } from 'vitest';

import { createBudget } from '../budget';
import { createDirectory } from '../directory';
import type { IOutside, IPersonErrands } from '../errands';
import { CHECK_ADDRESS } from '../people';
import { knockAtOverdue } from '../watchman';

const MINUTE = 60_000;
const DAY = 86_400_000;
const START = Date.parse('2026-12-19T03:00:00Z');

function setting() {
  const { sql } = nodeSql();
  const world = { now: START, alarm: undefined as number | undefined, logs: [] as string[] };
  let ids = 0;
  const create = () =>
    createDirectory(
      sql,
      {
        now: () => world.now,
        newId: () => `random-${(ids += 1)}`,
        setAlarm: (at) => void (world.alarm = at),
        log: (event, detail) => void world.logs.push(`${event} ${JSON.stringify(detail)}`),
      },
      { units: 1_000, searches: 10 },
    );
  let directory = create();

  const calls: string[] = [];
  const outside = {
    erase: [] as (boolean | Error)[],
    runs: [] as (IRunDeletionView | Error)[],
    sessionEnded: [] as Error[],
  };
  const person = (id: string): IPersonErrands => ({
    sessionEnded: (session) => {
      calls.push(`${id} session ${session}`);
      const failure = outside.sessionEnded.shift();
      return failure ? Promise.reject(failure) : Promise.resolve();
    },
    request: ({ method, path, body }) => {
      calls.push(`${id} ${method} ${path} ${JSON.stringify(body)}`);
      return Promise.resolve({ status: 200, body: {} });
    },
    erase: () => {
      calls.push(`${id} erase`);
      const answer = outside.erase.shift() ?? true;
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  });
  const there: IOutside = {
    person,
    platform: {
      deleteEndUserRuns: (who) => {
        calls.push(`platform ${who}`);
        const answer = outside.runs.shift() ?? { deleted: 0, stopping: 0, more: false };
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
  };
  return {
    sql,
    world,
    calls,
    outside,
    get directory() {
      return directory;
    },
    restart: () => void (directory = create()),
    work: () => directory.work(there),
    /** Moves the clock to the alarm that is set and rings it. */
    async ring() {
      world.now = Math.max(world.now, world.alarm ?? world.now);
      await directory.work(there);
    },
    signUp(email: string, session = `session-${email}`) {
      directory.issueCode(email, `net-${email}`, `r-${session}`, 'hash', world.now, email, true);
      const redeemed = directory.redeemCode(
        email,
        `r-${session}`,
        'hash',
        session,
        `person-${email}`,
        world.now,
        email,
      );
      return redeemed.kind === 'ok' ? redeemed.userId : redeemed.kind;
    },
  };
}

describe('a person', () => {
  it('has an id for the object and another the platform knows them by', () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    const who = s.directory.getSession('session-a@example.org', s.world.now);
    expect(who).toMatchObject({ userId: id, email: 'a@example.org', opened: false });
    expect(who?.endUser).toMatch(/^random-/u);
    expect(who?.endUser).not.toBe(id);
  });

  it('is new until the object was opened, with the language and zone told last before that', () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.directory.remember(id, { locale: 'en', zone: 'Europe/Paris' });
    s.restart();
    expect(s.directory.getSession('session-a@example.org', s.world.now)).toMatchObject({
      locale: 'en',
      zone: 'Europe/Paris',
      opened: false,
    });
    s.directory.opened(id);
    expect(s.directory.remember(id, { locale: 'ko', zone: 'UTC' })).toMatchObject({
      locale: 'en',
      zone: 'Europe/Paris',
      opened: true,
    });
  });

  it('stays signed in for ninety days after the last use', () => {
    const s = setting();
    s.signUp('a@example.org');
    const asks = () => s.directory.getSession('session-a@example.org', s.world.now);
    s.world.now += 80 * DAY;
    expect(asks()).toBeDefined();
    s.world.now += 80 * DAY;
    expect(asks()).toBeDefined();
    s.world.now += 91 * DAY;
    expect(asks()).toBeUndefined();
  });
});

describe('a directory that newer code has written to', () => {
  it('is left alone by older code', () => {
    const { sql } = setting();
    sql.run('UPDATE steps SET done = done + 1');
    const runtime = {
      now: () => START,
      newId: () => 'id',
      setAlarm: () => undefined,
      log: () => undefined,
    };
    expect(() => createDirectory(sql, runtime, { units: 1, searches: 1 })).toThrow(
      /newer version/u,
    );
  });
});

describe('the end of a session', () => {
  it('is told to the object, again and again until it took it, also over a restart', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.outside.sessionEnded.push(new Error('away'));
    s.directory.endSession('session-a@example.org');
    expect(s.directory.getSession('session-a@example.org', s.world.now)).toBeUndefined();
    expect(s.world.alarm).toBe(START);
    await s.ring();
    expect(s.world.alarm).toBe(START + 5_000);
    s.restart();
    await s.ring();
    await s.ring();
    expect(s.calls).toEqual(Array(2).fill(`${id} session session-a@example.org`));
  });

  it('is also told when its time has passed', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.world.now += 91 * DAY;
    await s.ring();
    await s.ring();
    expect(s.calls).toEqual([`${id} session session-a@example.org`]);
  });
});

describe('the budget of the day', () => {
  const run = (name: string, units: number, lane: 'asked' | 'own' = 'asked', searches = 0) => ({
    run: name,
    units,
    lane,
    searches,
  });

  it('is kept for a run once, however often it is asked, and corrected once', () => {
    const { directory } = setting();
    expect(directory.reserve(run('a', 800))).toEqual({ searches: 0 });
    expect(directory.reserve(run('a', 800))).toEqual({ searches: 0 });
    expect(directory.reserve(run('b', 200))).toBe('day_used');
    directory.settle({ run: 'a', units: 100 });
    directory.settle({ run: 'a', units: 0 });
    expect(directory.reserve(run('b', 800))).toEqual({ searches: 0 });
    expect(directory.reserve(run('c', 1))).toBe('day_used');
  });

  it('leaves the last tenth to what the assistant promised to prepare', () => {
    const { directory } = setting();
    directory.reserve(run('a', 900));
    expect(directory.reserve(run('b', 1))).toBe('day_used');
    expect(directory.reserve(run('c', 100, 'own'))).toEqual({ searches: 0 });
    expect(directory.reserve(run('d', 1, 'own'))).toBe('day_used');
  });

  it('gives the searches that are left, and takes back those not made', () => {
    const { directory } = setting();
    expect(directory.reserve(run('a', 1, 'asked', 8))).toEqual({ searches: 8 });
    expect(directory.reserve(run('b', 1, 'asked', 8))).toEqual({ searches: 2 });
    expect(directory.reserve(run('c', 1, 'asked', 8))).toEqual({ searches: 0 });
    directory.settle({ run: 'a', searches: 3 });
    expect(directory.reserve(run('d', 1, 'asked', 8))).toEqual({ searches: 5 });
  });

  it('holds what was reserved when nobody says what was used, and starts over with the next day', () => {
    const s = setting();
    s.directory.reserve(run('a', 900));
    s.directory.settle({ run: 'a' });
    expect(s.directory.reserve(run('b', 1))).toBe('day_used');
    s.world.now += DAY;
    expect(s.directory.reserve(run('b', 900))).toEqual({ searches: 0 });
    // The report of yesterday's run does not touch today.
    s.directory.settle({ run: 'a', units: 0 });
    expect(s.directory.reserve(run('c', 1))).toBe('day_used');
  });

  it('is none at all when the service was not told how much there is', () => {
    const budget = createBudget(setting().sql, { units: Number.NaN, searches: Number.NaN });
    expect(budget.reserve(run('a', 1, 'own', 1), START)).toBe('day_used');
    expect(budget.reserve(run('b', 0, 'own', 1), START)).toEqual({ searches: 0 });
  });

  it('holds the daily service limit for each kind independently', () => {
    const { directory } = setting();
    const taken = (what: Parameters<typeof directory.take>[0]) =>
      Array.from({ length: 600 }, () => directory.take(what)).filter(Boolean).length;
    expect(taken('temporarySearches')).toBe(20);
    expect(taken('remoteBrowsers')).toBe(40);
    expect([taken('letters'), taken('mails')]).toEqual([100, 500]);
  });
});

describe('objects that should have spoken', () => {
  function people(s: ReturnType<typeof setting>, count: number) {
    return Array.from({ length: count }, (_, at) => {
      s.world.now += MINUTE;
      const id = s.signUp(`p${at}@example.org`);
      s.directory.expect(id, START - DAY + at * MINUTE);
      return id;
    });
  }
  const round = (
    s: ReturnType<typeof setting>,
    wake: (person: string) => Promise<void>,
    fails: () => boolean = () => false,
  ): Promise<void> =>
    knockAtOverdue({
      // Another object: after an exception its stub is of no use any more.
      directory: () => {
        let broken = false;
        const ask = <T>(answer: () => T): Promise<T> => {
          broken ||= fails();
          return broken ? Promise.reject(new Error('reset')) : Promise.resolve(answer());
        };
        return {
          overdue: () => ask(() => s.directory.overdue()),
          knockFailed: (person) => ask(() => s.directory.knockFailed(person)),
        };
      },
      wake,
      now: () => s.world.now,
      pause: (ms) => {
        s.world.now += ms;
        return Promise.resolve();
      },
      log: (event) => void s.world.logs.push(event),
    });

  it('are all knocked at, twenty at a time and the longest overdue first', async () => {
    const s = setting();
    const ids = people(s, 45);
    const knocked: string[] = [];
    let open = 0;
    let most = 0;
    await round(s, async (person) => {
      knocked.push(person);
      most = Math.max(most, (open += 1));
      await Promise.resolve();
      s.directory.expect(person, null);
      open -= 1;
    });
    expect(knocked).toEqual(ids);
    expect(most).toBe(20);
    expect(s.directory.late()).toBe(0);
  });

  it('wait longer each time one fails, and do not keep the others back', async () => {
    const s = setting();
    const [broken = '', whole = ''] = people(s, 2);
    const knocked: string[] = [];
    const wake = (person: string) => {
      knocked.push(person);
      if (person === broken) return Promise.reject(new Error('broken'));
      s.directory.expect(whole, null);
      return Promise.resolve();
    };
    await round(s, wake);
    expect(knocked).toEqual([broken, whole]);
    for (let rounds = 0; rounds < 12; rounds += 1) {
      s.world.now += 5 * MINUTE;
      await round(s, wake);
    }
    expect(knocked.filter((person) => person === broken)).toHaveLength(3);
    expect(s.directory.late()).toBe(1);
  });

  it('are knocked at although the directory fails in between, unless it does not come back', async () => {
    const s = setting();
    const [broken = '', ...others] = people(s, 25);
    const knocked: string[] = [];
    let asked = 0;
    const wake = (person: string) => {
      knocked.push(person);
      if (person === broken) return Promise.reject(new Error('broken'));
      s.directory.expect(person, null);
      return Promise.resolve();
    };
    // The first question, and then the word that a knock failed.
    await round(s, wake, () => [1, 3].includes((asked += 1)));
    expect(knocked).toEqual([broken, ...others]);
    s.directory.expect(broken, START - DAY);
    await round(s, wake, () => true);
    expect(knocked).toHaveLength(25);
  });

  it('are left alone while their own alarm may still ring, or when they expect nothing', () => {
    const s = setting();
    const [soon = '', never = ''] = people(s, 2);
    s.directory.expect(soon, s.world.now - 30_000);
    s.directory.expect(never, null);
    expect(s.directory.overdue()).toEqual([]);
    s.world.now += MINUTE;
    expect(s.directory.overdue()).toEqual([soon]);
    expect(s.directory.late()).toBe(0);
  });
});

describe('leaving', () => {
  it('ends every session at once, frees the address and empties the object', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    const { endUser } = s.directory.getSession('session-a@example.org', s.world.now)!;
    s.directory.endSession('another');
    s.directory.leave(id);
    expect(s.directory.getSession('session-a@example.org', s.world.now)).toBeUndefined();
    await s.ring();
    expect(s.calls).toEqual([`${id} erase`]);
    expect(JSON.stringify(s.sql.all('SELECT * FROM people'))).not.toContain('a@example.org');
    await s.ring();
    expect(s.world.now).toBe(START + MINUTE);
    expect(s.calls).toEqual([`${id} erase`, `platform ${endUser}`]);
  });

  it('goes on after every interruption, until the object and the platform are done', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.outside.erase.push(new Error('reset'), false);
    s.outside.runs.push(new Error('away'), { deleted: 0, stopping: 1, more: false });
    s.directory.leave(id);
    for (let rings = 0; rings < 6; rings += 1) {
      s.restart();
      await s.ring();
    }
    expect(s.calls.map((call) => call.split(' ').at(call.startsWith('platform') ? 0 : 1))).toEqual([
      'erase',
      'erase',
      'erase',
      'platform',
      'platform',
      'platform',
    ]);
    expect(s.sql.all("SELECT * FROM errands WHERE what <> 'sweep'")).toEqual([]);
  });

  it('is taken up again when the directory itself was lost in the middle', async () => {
    const s = setting();
    s.directory.leave(s.signUp('a@example.org'));
    // Begun, and the object went away before anything came back.
    void s.directory.work({
      person: () => ({ erase: () => new Promise(() => undefined) }) as unknown as IPersonErrands,
      platform: {} as IOutside['platform'],
    });
    s.restart();
    await s.ring();
    expect(s.calls).toHaveLength(1);
  });

  it('empties the object once more when it was opened too late, also while it is being emptied', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.directory.leave(id);
    let late: boolean | undefined;
    await s.directory.work({
      person: () =>
        ({
          erase: () => {
            s.calls.push('erase');
            // Emptied, and the opening that was still on its way arrives before the answer is back.
            late ??= s.directory.opened(id);
            return Promise.resolve(true);
          },
        }) as unknown as IPersonErrands,
      platform: {} as IOutside['platform'],
    });
    expect(late).toBe(false);
    expect(s.calls).toEqual(['erase', 'erase']);
  });

  it('keeps the pause of a try that failed, however often the object speaks up meanwhile', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.outside.erase.push(false, false, false);
    s.directory.leave(id);
    await s.ring();
    s.directory.expect(id, null);
    await s.work();
    expect(s.calls).toHaveLength(1);
    expect(s.world.alarm).toBe(START + 5_000);
  });

  it('empties an object that says when it acts next although its person has left', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.directory.leave(id);
    await s.ring();
    s.calls.length = 0;
    // Whoever opened it was lost before they could say so.
    s.directory.expect(id, null);
    s.directory.expect('nobody', null);
    await s.work();
    expect(s.calls).toEqual([`${id} erase`]);
  });

  it('keeps what the platform knew the person by for thirty days', async () => {
    const s = setting();
    s.directory.leave(s.signUp('a@example.org'));
    const kept = () => s.sql.all('SELECT end_user FROM gone').length;
    while (s.world.now < START + 29 * DAY) await s.ring();
    expect(kept()).toBe(1);
    while (s.world.now < START + 32 * DAY) await s.ring();
    expect(kept()).toBe(0);
  });

  it('starts anew for somebody who signs up again', () => {
    const s = setting();
    s.directory.leave(s.signUp('a@example.org'));
    s.world.now += 2 * MINUTE;
    s.directory.issueCode('a@example.org', 'n', 'r2', 'h', s.world.now, 'a@example.org', true);
    expect(
      s.directory.redeemCode('a@example.org', 'r2', 'h', 's2', 'other', s.world.now, 'a'),
    ).toMatchObject({ kind: 'ok', userId: 'other', isNew: true });
  });
});

describe('a person who wants no more mails', () => {
  it('has the reminders by mail turned off in the object', async () => {
    const s = setting();
    const id = s.signUp('a@example.org');
    s.directory.stopReminderMails(id);
    s.directory.stopReminderMails('nobody');
    await s.ring();
    expect(s.calls).toEqual([`${id} PATCH /profile {"mailReminders":false}`]);
  });

  it('gets no letters at an address that was stopped', () => {
    const { directory } = setting();
    directory.stopLetters('digest');
    directory.stopLetters('digest');
    expect([directory.stopped('digest'), directory.stopped('other')]).toEqual([true, false]);
  });
});

it('every session of the check ends the one before, of one account', async () => {
  const s = setting();
  const first = s.directory.checkSession('check-1');
  const second = s.directory.checkSession('check-2');
  expect(first).toMatchObject({ email: CHECK_ADDRESS });
  expect(second.userId).toBe(first.userId);
  expect(s.directory.getSession('check-1', s.world.now)).toBeUndefined();
  expect(s.directory.getSession('check-2', s.world.now)).toBeDefined();
  await s.ring();
  expect(s.calls).toEqual([`${first.userId} session check-1`]);
});
