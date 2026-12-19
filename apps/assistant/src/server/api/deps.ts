/** What the API stands on: the directory, the people's objects and the Worker's configuration. */
import type { ILimiter, IMail, ISignInStore } from '@robota-sdk/service-kit';

import type { TLocale } from '../../shared/contract';
import type { IPerson } from '../directory/people';
import type { IPersonAnswer, IPersonRequest } from '../person/routes';
import type { IOpening } from '../profile';

/** The directory as the Worker reaches it, in another object. */
export interface IDirectoryCalls extends Omit<ISignInStore, 'getSession'> {
  getSession(session: string, now: number): Promise<IPerson | undefined>;
  checkSession(session: string): Promise<IPerson>;
  remember(person: string, opening: { locale: TLocale; zone: string }): Promise<IPerson>;
  opened(person: string): Promise<void>;
  leave(person: string): Promise<void>;
  stopLetters(address: string): Promise<void>;
  stopReminderMails(person: string): Promise<void>;
  late(): Promise<number>;
}

/** A person's object as the Worker reaches it. */
export interface IPersonCalls {
  open(opening: IOpening & { person: string; endUser: string }): Promise<{ isNew: boolean }>;
  request(request: IPersonRequest): Promise<IPersonAnswer>;
}

export interface IApiDeps {
  directory: IDirectoryCalls;
  person(id: string): IPersonCalls;
  /** Signs codes, sessions and stop links; at least 32 characters. */
  secret: string;
  /** Opens the live check's own account; without it there is no such route. */
  checkToken?: string;
  signUp: boolean;
  codesFrom: string;
  sendCode?: (mail: IMail) => Promise<void>;
  limiters: { signIn?: ILimiter; mail?: ILimiter; say?: ILimiter; api?: ILimiter };
  showCodes: boolean;
  show(code: string): void;
  now(): number;
  log(event: string, detail: Record<string, unknown>): void;
}
