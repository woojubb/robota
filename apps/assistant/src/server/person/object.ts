/** One object for each person: their database, their one alarm, and nothing of anybody else. */
import { DurableObject } from 'cloudflare:workers';

import { durableSql, randomId } from '@robota-sdk/service-kit';

import { createUnderWay } from '../data/under-way';
import type { IEnv } from '../env';
import type { IOpening } from '../profile';
import { createPerson, type IPersonParts } from './compose';
import { createAlarm, createHost, type IOwner } from './host';
import { refusalBody, type IPersonAnswer, type IPersonRequest } from './routes';

const ENDING_LIMIT_MS = 30_000;

export class Person extends DurableObject<IEnv> {
  private readonly person: IPersonParts;
  private readonly underWay = createUnderWay();
  private erasing: Promise<boolean> | undefined;

  constructor(ctx: DurableObjectState, env: IEnv) {
    super(ctx, env);
    const { storage } = ctx;
    const log = (event: string, detail: Record<string, unknown>) =>
      console.log(JSON.stringify({ event, ...detail }));
    const host = createHost(env, () => storage.kv.get<IOwner>('owner'), log);
    const keep = (work: Promise<void>) => {
      this.underWay.begin(work);
      ctx.waitUntil(work);
    };
    this.person = createPerson(
      durableSql(storage),
      {
        now: () => Date.now(),
        newId: () => randomId(),
        keep,
        setAlarm: createAlarm({
          now: () => Date.now(),
          set: (at) => {
            if (at === null) void storage.deleteAlarm();
            else void storage.setAlarm(Math.max(at, Date.now()));
          },
          expect: (at) => host.service.expect(at),
          keep,
          log,
        }),
        log,
      },
      host,
    );
  }

  /** From the first step of leaving on nothing speaks up any more, whatever interrupts the rest. */
  private get leaving(): boolean {
    return this.ctx.storage.kv.get('leaving') === true;
  }

  open({ person, endUser, ...opening }: IOpening & IOwner): { isNew: boolean } {
    this.ctx.storage.kv.put<IOwner>('owner', { person, endUser });
    const { email, locale, zone } = opening;
    return this.person.open({ email, locale, zone });
  }

  request(request: IPersonRequest): Promise<IPersonAnswer> {
    if (this.leaving) return Promise.resolve({ status: 401, body: refusalBody('signed_out') });
    return this.person.request(request);
  }

  sessionEnded(session: string): void {
    this.person.sessionEnded(session);
  }

  /** The directory's knock: the same work as the alarm's. */
  wake(): void {
    if (!this.leaving) this.person.wake();
  }

  override alarm(): void {
    this.wake();
  }

  /** Takes everything of the person away. False: something is still under way, ask again. */
  erase(): Promise<boolean> {
    this.erasing ??= this.takeAway().finally(() => (this.erasing = undefined));
    return this.erasing;
  }

  private async takeAway(): Promise<boolean> {
    const { storage } = this.ctx;
    storage.kv.put('leaving', true);
    if (!(await this.person.leave())) return false;
    if (!(await this.underWay.ended(ENDING_LIMIT_MS))) return false;
    await storage.deleteAll();
    return true;
  }
}
