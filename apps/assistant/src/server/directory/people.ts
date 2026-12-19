/** Who there is: accounts by address, their sessions, and whether their object has been opened. */
import {
  createSignInRules,
  numberOf,
  textOf,
  type ISql,
  type ISessionLife,
} from '@robota-sdk/service-kit';

import { LIMITS, type TLocale } from '../../shared/contract';

/** Sessions last this long and are extended by use. */
export const SESSION_LIFE: ISessionLife = {
  lifetimeMs: LIMITS.sessionDays * 86_400_000,
  renewed: true,
};
/** The live check signs in as this person without a code. Nothing is ever sent to the address. */
export const CHECK_ADDRESS = 'check@example.com';

export interface IPerson {
  /** Names the person's object. */
  userId: string;
  /** What the platform knows the person by: random as well, and of no use to find the object. */
  endUser: string;
  email: string;
  locale: TLocale;
  zone: string;
  /** Their object has what it needs. */
  opened: boolean;
}

/** Until the page has said where the person is. */
const FIRST = { locale: 'ko', zone: 'Asia/Seoul' } as const;

export function createPeople(sql: ISql, newId: () => string) {
  function byColumn(column: 'id' | 'email', value: string): IPerson | undefined {
    const row = sql.all(`SELECT * FROM people WHERE ${column} = ?`, value)[0];
    if (!row) return undefined;
    return {
      userId: textOf(row, 'id'),
      endUser: textOf(row, 'end_user'),
      email: textOf(row, 'email'),
      locale: textOf(row, 'locale') as TLocale,
      zone: textOf(row, 'zone'),
      opened: numberOf(row, 'opened') === 1,
    };
  }

  function admit(input: { email: string; newId: string; now: number }) {
    const known = byColumn('email', input.email);
    if (known) return { userId: known.userId, isNew: !known.opened };
    sql.run(
      'INSERT INTO people (id, end_user, email, locale, zone, joined_at) VALUES (?, ?, ?, ?, ?, ?)',
      input.newId,
      newId(),
      input.email,
      FIRST.locale,
      FIRST.zone,
      input.now,
    );
    return { userId: input.newId, isNew: true };
  }

  const rules = createSignInRules(
    sql,
    { find: (email) => byColumn('email', email)?.userId, admit },
    SESSION_LIFE,
  );

  return {
    rules,
    get: (person: string) => byColumn('id', person),

    /** The person a session belongs to; asking counts as using it. */
    ofSession(session: string, now: number): IPerson | undefined {
      const person = rules.sessionAccount(session, now);
      return person === undefined ? undefined : byColumn('id', person);
    },

    /** What the object is opened with; once it is open, the language and zone are the object's own. */
    remember(person: string, opening: { locale: TLocale; zone: string }): IPerson | undefined {
      sql.run(
        'UPDATE people SET locale = ?, zone = ? WHERE id = ? AND opened = 0',
        opening.locale,
        opening.zone,
        person,
      );
      return byColumn('id', person);
    },
    opened: (person: string): void => sql.run('UPDATE people SET opened = 1 WHERE id = ?', person),

    /** Opens a session of the check's own account; `ended` are the ones before it. */
    checkSession(session: string, now: number): { person: string; ended: string[] } {
      const { userId } = admit({ email: CHECK_ADDRESS, newId: newId(), now });
      const ended = rules.endSessionsOf(userId);
      sql.run(
        'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        session,
        userId,
        now,
        now + SESSION_LIFE.lifetimeMs,
      );
      return { person: userId, ended };
    },

    /** Frees the address and ends the sessions. The counts of the day stay. */
    remove(person: IPerson): void {
      rules.forgetAccount(person.userId, person.email);
      sql.run('DELETE FROM people WHERE id = ?', person.userId);
    },

    /** Who the sessions belong to that are past their time. */
    expiring: (now: number) =>
      sql.all('SELECT token_hash, user_id FROM sessions WHERE expires_at < ?', now).map((row) => ({
        session: textOf(row, 'token_hash'),
        person: textOf(row, 'user_id'),
      })),
  };
}
