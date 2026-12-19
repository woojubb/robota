/** The one object that holds the directory: its database, its alarm, and the way to the people's objects. */
import { DurableObject } from 'cloudflare:workers';

import { durableSql, randomId } from '@robota-sdk/service-kit';

import type { TLocale } from '../../shared/contract';
import type { IEnv } from '../env';
import type { IService } from '../person/ports';
import { createPlatformRuns } from '../platform-runs';
import { createDirectory, type TDirectory } from './directory';
import type { IPerson } from './people';

type TInput<K extends keyof TDirectory> = TDirectory[K] extends (...input: infer I) => unknown
  ? I
  : never;

export class Directory extends DurableObject<IEnv> {
  private readonly directory: TDirectory;

  constructor(ctx: DurableObjectState, env: IEnv) {
    super(ctx, env);
    const { storage } = ctx;
    this.directory = createDirectory(
      durableSql(storage),
      {
        now: () => Date.now(),
        newId: () => randomId(),
        setAlarm: (at) => void storage.setAlarm(Math.max(at, Date.now())),
        log: (event, detail) => console.log(JSON.stringify({ event, ...detail })),
      },
      { units: Number(env.DAILY_UNITS), searches: Number(env.DAILY_SEARCHES) },
    );
    this.directory.alarm();
  }

  issueCode(...input: TInput<'issueCode'>) {
    return this.directory.issueCode(...input);
  }
  confirmCode(request: string): void {
    this.directory.confirmCode(request);
  }
  withdrawCode(...input: TInput<'withdrawCode'>): void {
    this.directory.withdrawCode(...input);
  }
  redeemCode(...input: TInput<'redeemCode'>) {
    return this.directory.redeemCode(...input);
  }
  getSession(session: string, now: number): IPerson | undefined {
    return this.directory.getSession(session, now);
  }
  endSession(session: string): void {
    this.directory.endSession(session);
  }
  checkSession(session: string): IPerson {
    return this.directory.checkSession(session);
  }
  remember(person: string, opening: { locale: TLocale; zone: string }): IPerson {
    return this.directory.remember(person, opening);
  }
  opened(person: string): void {
    this.directory.opened(person);
  }
  leave(person: string): void {
    this.directory.leave(person);
  }

  reserve(input: Parameters<IService['reserve']>[0]) {
    return this.directory.reserve(input);
  }
  settle(input: Parameters<IService['settle']>[0]): void {
    this.directory.settle(input);
  }
  take(what: 'letters' | 'mails'): boolean {
    return this.directory.take(what);
  }
  stopped(address: string): boolean {
    return this.directory.stopped(address);
  }
  stopLetters(address: string): void {
    this.directory.stopLetters(address);
  }
  stopReminderMails(person: string): void {
    this.directory.stopReminderMails(person);
  }

  expect(person: string, at: number | null): void {
    this.directory.expect(person, at);
  }
  overdue(): string[] {
    return this.directory.overdue();
  }
  knockFailed(person: string): void {
    this.directory.knockFailed(person);
  }
  late(): number {
    return this.directory.late();
  }

  override async alarm(): Promise<void> {
    const { PERSON, PLATFORM_URL, PLATFORM_KEY } = this.env;
    await this.directory.work({
      person: (id) => PERSON.get(PERSON.idFromName(id)),
      runs: createPlatformRuns({ baseUrl: PLATFORM_URL, key: PLATFORM_KEY }),
    });
  }
}
