/**
 * The two kinds of objects: what each can be asked, and the way to them. Whoever asks one knows it only by
 * this, so neither the configuration nor the callers depend on the classes.
 */
import type { createSignInRules } from '@robota-sdk/service-kit';

import type { TLocale } from '../shared/contract';
import type { IPerson } from './directory/people';
import type { IEnv } from './env';
import type { IService } from './person/ports';
import type { IPersonAnswer, IPersonRequest } from './person/routes';
import type { IOpening } from './profile';

type TSignInRules = ReturnType<typeof createSignInRules>;

/** The one that knows who there is, and counts over everybody. */
export interface IDirectoryObject extends Pick<
  TSignInRules,
  'issueCode' | 'confirmCode' | 'withdrawCode' | 'redeemCode'
> {
  getSession(session: string, now: number): IPerson | undefined;
  hasPerson(person: string): boolean;
  endSession(session: string): void;
  /** Opens a session of the live check's own account and ends the one before. */
  checkSession(session: string): IPerson;
  /** What the object is to be opened with. Nobody: the person has left. */
  remember(person: string, opening: { locale: TLocale; zone: string }): IPerson | undefined;
  /** The object was opened. False: the person has left meanwhile, and the object is emptied again. */
  opened(person: string): boolean;
  leave(person: string): void;

  reserve(input: Parameters<IService['reserve']>[0]): { searches: number } | 'day_used';
  settle(input: Parameters<IService['settle']>[0]): void;
  take(what: 'letters' | 'mails' | 'temporarySearches'): boolean;
  /** Addresses that want no letters, by their digest. */
  stopped(address: string): boolean;
  stopLetters(address: string): void;
  stopReminderMails(person: string): void;

  /** When the person's object has to act next. */
  expect(person: string, at: number | null): void;
  /** Objects to knock at now; each is named once in a round. */
  overdue(): string[];
  knockFailed(person: string): void;
  late(): number;
}

/** Both ids of the person an object belongs to. */
export interface IOwner {
  /** The object's own name, which only the directory knows. */
  person: string;
  /** What the platform knows the person by. */
  endUser: string;
}

export interface IPersonObject {
  open(opening: IOpening & IOwner): { isNew: boolean };
  request(request: IPersonRequest): Promise<IPersonAnswer>;
  sessionEnded(session: string): void;
  /** The same work as the object's own alarm. */
  wake(): void;
  /** Takes everything of the person away. False: something is still under way, ask again. */
  erase(): Promise<boolean>;
}

/** An object as it is asked from elsewhere: every answer takes its time, and may not come. */
export type TRemote<T> = {
  [K in keyof T]: T[K] extends (...input: infer I) => infer R
    ? (...input: I) => Promise<Awaited<R>>
    : never;
};

/** Near the people it is made for. */
const NEAR = { locationHint: 'apac-ne' } as const;

/** After an exception a stub is of no use any more: take another. */
export const directoryOf = ({ DIRECTORY }: IEnv) =>
  DIRECTORY.get(DIRECTORY.idFromName('directory'), NEAR) as unknown as TRemote<IDirectoryObject>;
export const personOf = ({ PERSON }: IEnv, person: string) =>
  PERSON.get(PERSON.idFromName(person), NEAR) as unknown as TRemote<IPersonObject>;
