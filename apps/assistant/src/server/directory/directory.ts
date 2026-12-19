/**
 * Who there is, and what is counted over everybody: the rules of the one directory, without its runtime.
 * Every method is one uninterrupted step; what has to happen elsewhere becomes an errand of that step.
 */
import { dayOf, type ISql, type TIssueCode, type TRedeem } from '@robota-sdk/service-kit';

import type { TLocale } from '../../shared/contract';
import type { IService } from '../person/ports';
import { createBudget } from './budget';
import { createErrands, runErrand, type IErrand, type IOutside } from './errands';
import { createPeople, type IPerson } from './people';
import { bringDirectoryUp } from './schema';
import { createWakes } from './wakes';
import { within } from './within';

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

export function createDirectory(
  sql: ISql,
  runtime: IDirectoryRuntime,
  limits: { units: number; searches: number },
) {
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

  function finished(errand: IErrand): void {
    step((send) => {
      errands.done(errand);
      if (errand.what === 'sweep') send(errand, DAY_MS);
      // A run that was on its way to the platform while the person left is found there now.
      if (errand.what === 'empty' && errand.detail)
        send({ what: 'runs', detail: errand.detail }, ASK_AGAIN_MS);
    });
  }

  async function run(errand: IErrand, outside: IOutside): Promise<void> {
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
    issueCode: (...input: Parameters<typeof rules.issueCode>): TIssueCode =>
      rules.issueCode(...input),
    confirmCode: (request: string): void => rules.confirmCode(request),
    withdrawCode: (...input: Parameters<typeof rules.withdrawCode>): void =>
      rules.withdrawCode(...input),
    redeemCode: (...input: Parameters<typeof rules.redeemCode>): TRedeem =>
      rules.redeemCode(...input),
    getSession: (session: string, now: number): IPerson | undefined =>
      people.ofSession(session, now),
    /** What hung on the session in the person's object goes with it. */
    endSession(session: string): void {
      step((send) => {
        const person = rules.sessionAccount(session, runtime.now());
        rules.endSession(session);
        if (person !== undefined) send({ what: 'session', person, detail: session });
      });
    },
    checkSession(session: string): IPerson {
      return step((send) => {
        const { person, ended } = people.checkSession(session, runtime.now());
        for (const before of ended) send({ what: 'session', person, detail: before });
        return people.get(person)!;
      });
    },

    remember: (person: string, opening: { locale: TLocale; zone: string }): IPerson =>
      people.remember(person, opening),
    opened: (person: string): void => people.opened(person),

    /** Sessions and address are gone at once; the rest goes on from here, also over a restart. */
    leave(id: string): void {
      step((send) => {
        const person = people.get(id);
        if (!person) return;
        people.remove(person);
        errands.dropOf(id);
        sql.run(
          'INSERT INTO gone (end_user, at) VALUES (?, ?) ON CONFLICT (end_user) DO NOTHING',
          person.endUser,
          runtime.now(),
        );
        send({ what: 'empty', person: id, detail: person.endUser });
      });
    },

    reserve: (input: Parameters<IService['reserve']>[0]) => budget.reserve(input, runtime.now()),
    settle: (input: Parameters<IService['settle']>[0]): void => budget.settle(input),
    take: (what: 'letters' | 'mails'): boolean => budget.take(what, runtime.now()),

    /** By digest: the address of somebody who wants no letters is not kept. */
    stopped: (address: string): boolean =>
      sql.all('SELECT 1 FROM letter_stops WHERE address = ?', address).length > 0,
    stopLetters: (address: string): void =>
      sql.run(
        'INSERT INTO letter_stops (address, at) VALUES (?, ?) ON CONFLICT (address) DO NOTHING',
        address,
        runtime.now(),
      ),
    stopReminderMails(person: string): void {
      step((send) => {
        if (people.get(person)) send({ what: 'quiet', person });
      });
    },

    expect: (person: string, at: number | null): void => wakes.expect(person, at),
    overdue: (): string[] => wakes.overdue(runtime.now()),
    knockFailed: (person: string): void => wakes.knockFailed(person, runtime.now()),
    late: (): number => wakes.late(runtime.now()),

    /** Does the errands that are due, until none is. */
    async work(outside: IOutside): Promise<void> {
      for (;;) {
        const due = errands.claim(runtime.now());
        // Set before anything is begun, so that an interrupted round is taken up again.
        alarm();
        if (due.length === 0) return;
        await Promise.all(due.map((errand) => run(errand, outside)));
      }
    },
    /** For the runtime's start: an alarm that was lost is set again. */
    alarm,
  };
}
export type TDirectory = ReturnType<typeof createDirectory>;
