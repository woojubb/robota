/** The one object that holds the directory: its database, its alarm, and the way to the people's objects. */
import { DurableObject } from 'cloudflare:workers';

import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { durableSql, randomId } from '@robota-sdk/service-kit';

import type { IEnv } from '../env';
import { personOf, type IDirectoryObject } from '../objects';
import { createDirectory, type IDirectory } from './directory';

type TInput<K extends keyof IDirectoryObject> = Parameters<IDirectoryObject[K]>;

export class Directory extends DurableObject<IEnv> implements IDirectoryObject {
  private readonly directory: IDirectory;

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
  getSession(...input: TInput<'getSession'>) {
    return this.directory.getSession(...input);
  }
  hasPerson(person: string): boolean {
    return this.directory.hasPerson(person);
  }
  endSession(session: string): void {
    this.directory.endSession(session);
  }
  checkSession(session: string) {
    return this.directory.checkSession(session);
  }
  remember(...input: TInput<'remember'>) {
    return this.directory.remember(...input);
  }
  opened(person: string): boolean {
    return this.directory.opened(person);
  }
  leave(person: string): void {
    this.directory.leave(person);
  }

  reserve(...input: TInput<'reserve'>) {
    return this.directory.reserve(...input);
  }
  settle(...input: TInput<'settle'>): void {
    this.directory.settle(...input);
  }
  take(what: 'letters' | 'mails' | 'temporarySearches'): boolean {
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
    const { PLATFORM_URL, PLATFORM_KEY } = this.env;
    await this.directory.work({
      person: (id) => personOf(this.env, id),
      platform: new PlatformClient({ baseUrl: PLATFORM_URL, token: PLATFORM_KEY }),
    });
  }
}
