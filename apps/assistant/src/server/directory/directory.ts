/**
 * Who there is, and what is counted over everybody: the rules of the one directory, without its runtime.
 * Every method is one uninterrupted step; what has to happen elsewhere becomes an errand of that step.
 */
import { dayOf, textOf, within, type ISql } from '@robota-sdk/service-kit';

import type { IDirectoryObject } from '../objects';
import { createBudget } from './budget';
import { createErrands, runErrand, type IErrand, type IOutside, type TClaimed } from './errands';
import { CHECK_ADDRESS, createPeople } from './people';
import { bringDirectoryUp } from './schema';
import { createWakes } from './wakes';

const DAY_MS = 86_400_000;
const DAYS_COUNTED = 2;
const GONE_KEPT_MS = 30 * DAY_MS;
const ASK_AGAIN_MS = 60_000;
const ERRAND_LIMIT_MS = 60_000;

export interface IDirectoryRuntime {
  now(): number;
  newId(): string;
  /** Sets the one alarm, at which `work` is to be called. */
  setAlarm(at: number): void;
  log(event: string, detail: Record<string, unknown>): void;
}

export interface IDirectory extends IDirectoryObject {
  /** Does the errands that are due, until none is. */
  work(outside: IOutside): Promise<void>;
  /** For the runtime's start: an alarm that was lost is set again. */
  alarm(): void;
}

export function createDirectory(
  sql: ISql,
  runtime: IDirectoryRuntime,
  limits: { units: number; searches: number },
): IDirectory {
  bringDirectoryUp(sql);
  const people = createPeople(sql, () => runtime.newId());
  const budget = createBudget(sql, limits);
  const wakes = createWakes(sql);
  const errands = createErrands(sql);
  const { rules } = people;

  function alarm(): void {
    const at = errands.nextAt();
    if (at !== undefined) runtime.setAlarm(at);
  }
  /** One step, with the errands it makes necessary. */
  function step<T>(work: (send: (errand: IErrand, inMs?: number) => void) => T): T {
    const result = sql.transaction(() =>
      work((errand, inMs = 0) => errands.add(errand, runtime.now() + inMs)),
    );
    alarm();
    return result;
  }

  function sweep(): void {
    const now = runtime.now();
    step((send) => {
      for (const { person, session } of people.expiring(now))
        send({ what: 'session', person, detail: session });
      rules.sweep(now);
      budget.sweep(dayOf(now - DAYS_COUNTED * DAY_MS));
      sql.run('DELETE FROM gone WHERE at < ?', now - GONE_KEPT_MS);
    });
  }

  /** The person has left, and their object speaks up: it was opened too late, and is emptied once more. */
  function emptyAgain(person: string): void {
    const gone = sql.all('SELECT end_user FROM gone WHERE person = ?', person)[0];
    if (gone) step((send) => send({ what: 'empty', person, detail: textOf(gone, 'end_user') }));
  }

  function finished(errand: TClaimed): void {
    step((send) => {
      errands.done(errand, runtime.now());
      if (errand.what === 'sweep') send(errand, DAY_MS);
      // A run that was on its way to the platform while the person left is found there now.
      if (errand.what === 'empty' && errand.detail)
        send({ what: 'runs', detail: errand.detail }, ASK_AGAIN_MS);
    });
  }

  async function run(errand: TClaimed, outside: IOutside): Promise<void> {
    let done = false;
    try {
      if (errand.what === 'sweep') sweep();
      done = await within(ERRAND_LIMIT_MS, runErrand(errand, outside));
    } catch (error) {
      runtime.log('failed', {
        what: `errand ${errand.what}`,
        kind: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (done) finished(errand);
    else errands.putOff(errand, runtime.now());
  }

  errands.add({ what: 'sweep' }, runtime.now() + DAY_MS);

  return {
    // Signing in: the rules of the kit, over the people here.
    issueCode(email, net, request, hash, now, address, allowNew) {
      const issued = rules.issueCode(email, net, request, hash, now, address, allowNew);
      if (issued !== 'ok' || email !== CHECK_ADDRESS) return issued;
      // Nobody reads mail there: it is counted and answered like any address, and has no code.
      rules.withdrawCode(request, address, net, false);
      return 'closed';
    },
    confirmCode: rules.confirmCode,
    withdrawCode: rules.withdrawCode,
    redeemCode: rules.redeemCode,
    getSession: people.ofSession,
    hasPerson: (person) => people.get(person) !== undefined,
    /** What hung on the session in the person's object goes with it. */
    endSession(session) {
      step((send) => {
        const person = rules.sessionAccount(session, runtime.now());
        rules.endSession(session);
        if (person !== undefined) send({ what: 'session', person, detail: session });
      });
    },
    checkSession(session) {
      return step((send) => {
        const { person, ended } = people.checkSession(session, runtime.now());
        for (const before of ended) send({ what: 'session', person, detail: before });
        return people.get(person)!;
      });
    },

    remember: people.remember,
    opened(person) {
      if (people.get(person)) {
        people.opened(person);
        return true;
      }
      emptyAgain(person);
      return false;
    },

    /** Sessions and address are gone at once; the rest goes on from here, also over a restart. */
    leave(id) {
      step((send) => {
        const person = people.get(id);
        if (!person) return;
        people.remove(person);
        errands.dropOf(id);
        sql.run(
          'INSERT INTO gone (person, end_user, at) VALUES (?, ?, ?)',
          id,
          person.endUser,
          runtime.now(),
        );
        send({ what: 'empty', person: id, detail: person.endUser });
      });
    },

    reserve: (input) => budget.reserve(input, runtime.now()),
    settle: budget.settle,
    take: (what) => budget.take(what, runtime.now()),

    /** By digest: the address of somebody who wants no letters is not kept. */
    stopped: (address) =>
      sql.all('SELECT 1 FROM letter_stops WHERE address = ?', address).length > 0,
    stopLetters: (address) =>
      sql.run(
        'INSERT INTO letter_stops (address, at) VALUES (?, ?) ON CONFLICT (address) DO NOTHING',
        address,
        runtime.now(),
      ),
    stopReminderMails(person) {
      step((send) => {
        if (people.get(person)) send({ what: 'quiet', person });
      });
    },

    expect(person, at) {
      if (people.get(person)) wakes.expect(person, at);
      // Every opening ends with this, so one whose Worker was lost before `opened` is noticed here.
      else emptyAgain(person);
    },
    overdue: () => wakes.overdue(runtime.now()),
    knockFailed: (person) => wakes.knockFailed(person, runtime.now()),
    late: () => wakes.late(runtime.now()),

    async work(outside) {
      for (;;) {
        const due = errands.claim(runtime.now());
        // Set before anything is begun, so that an interrupted round is taken up again.
        alarm();
        if (due.length === 0) return;
        await Promise.all(due.map((errand) => run(errand, outside)));
      }
    },
    alarm,
  };
}
