/** One object for each person: their database, their one alarm, and nothing of anybody else. */
import { DurableObject } from 'cloudflare:workers';

import { randomId } from '@robota-sdk/service-kit';

import type { IEnv } from '../env';
import type { IOpening } from '../profile';
import { createPerson, type IPersonParts } from './compose';
import { createHost } from './host';
import type { IPersonAnswer, IPersonRequest } from './routes';
import { durableSql } from './sql';

export class Person extends DurableObject<IEnv> {
  private readonly person: IPersonParts;

  constructor(ctx: DurableObjectState, env: IEnv) {
    super(ctx, env);
    const { storage } = ctx;
    const sql = durableSql(storage);
    const log = (event: string, detail: Record<string, unknown>) =>
      console.log(JSON.stringify({ event, ...detail }));
    const host = createHost(env, sql, log);
    this.person = createPerson(
      sql,
      {
        now: () => Date.now(),
        newId: () => randomId(),
        keep: (work) => ctx.waitUntil(work),
        setAlarm: (at) => {
          // Storage holds it until it rang; the directory notices when it does not.
          if (at === null) void storage.deleteAlarm();
          else void storage.setAlarm(Math.max(at, Date.now()));
          ctx.waitUntil(host.service.expect(at).catch(() => log('failed', { what: 'expect' })));
        },
        log,
      },
      host,
    );
  }

  open(opening: IOpening & { person: string }): { isNew: boolean } {
    this.ctx.storage.kv.put('person', opening.person);
    return this.person.open(opening);
  }

  request(request: IPersonRequest): Promise<IPersonAnswer> {
    return this.person.request(request);
  }

  sessionEnded(session: string): void {
    this.person.sessionEnded(session);
  }

  /** The directory's knock: the same work as the alarm's. */
  wake(): void {
    this.person.wake();
  }

  override alarm(): void {
    this.person.wake();
  }

  /** Takes everything of the person away. False: something is still under way, ask again. */
  async erase(): Promise<boolean> {
    if (!(await this.person.leave())) return false;
    await this.ctx.storage.deleteAll();
    return true;
  }
}
