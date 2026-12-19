/** A person's object on Node's SQLite, with a clock and an outside world a test holds in its hands. */
import { createPlatform } from '@robota-sdk/service-kit';
import { fakePlatform } from '@robota-sdk/service-kit/testing';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import type { IDeviceInput } from '../../shared/contract';
import { createPerson } from '../person/compose';
import type { IHost, IPorts, IPushMessage, TMailAnswer, TPushAnswer } from '../person/ports';
import type { IPlatformRuns } from '../platform-runs';
import type { IPersonAnswer } from '../person/routes';

export interface IStageOptions {
  now?: string;
  /** Parts a test stands in for, so that it needs only the ones it is about. */
  ports?: Partial<IPorts>;
  host?: Partial<IHost>;
  opened?: boolean;
  zone?: string;
  locale?: 'ko' | 'en';
}

export function stage(options: IStageOptions = {}) {
  const { sql, db } = nodeSql();
  const platform = fakePlatform();
  const world = {
    now: Date.parse(options.now ?? '2026-12-19T00:41:00Z'),
    /** When the one alarm rings; `null` is none. */
    alarm: null as number | null,
    pushed: [] as { device: IDeviceInput; message: IPushMessage }[],
    mailed: [] as { kind: 'reminder' | 'letter'; to: string; subject: string; text: string }[],
    reserved: [] as { run: string; lane: string; units: number; searches: number }[],
    settled: [] as { run: string; units?: number; searches?: number }[],
    logs: [] as { event: string; detail: Record<string, unknown> }[],
    deleted: [] as string[],
    cancelled: [] as string[],
    pushAnswer: 'taken' as TPushAnswer,
    mailAnswer: 'taken' as TMailAnswer,
    dayUsed: false,
  };
  const beside = new Set<Promise<void>>();
  let ids = 0;

  /** What a test needs of stopping and deleting runs: which were named. */
  const runs: IPlatformRuns = {
    deleteRun: (id) => {
      world.deleted.push(id);
      return Promise.resolve({ deleted: 1, stopping: 0, more: false });
    },
    cancelRun: (id) => {
      world.cancelled.push(id);
      return Promise.resolve();
    },
    deleteRunsOf: (endUserId) => {
      world.deleted.push(`all of ${endUserId}`);
      return Promise.resolve({ deleted: 0, stopping: 0, more: false });
    },
  };
  const host: IHost = {
    person: () => 'person-1',
    endUser: () => 'end-user-1',
    platform: {
      ...createPlatform({
        baseUrl: 'https://platform.test',
        key: 'key',
        fetch: platform.fetch,
        pause: () => Promise.resolve(),
      }),
      ...runs,
    },
    service: {
      reserve: (input) => {
        if (world.dayUsed) return Promise.resolve('day_used');
        world.reserved.push(input);
        return Promise.resolve({ searches: input.searches });
      },
      settle: (input) => {
        world.settled.push(input);
        return Promise.resolve();
      },
      take: () => Promise.resolve(true),
      stopped: () => Promise.resolve(false),
      expect: () => Promise.resolve(),
    },
    push: (device, message) => {
      world.pushed.push({ device, message });
      return Promise.resolve(world.pushAnswer);
    },
    pushKey: 'push-key',
    mail: (kind, mail) => {
      world.mailed.push({ kind, to: mail.to, subject: mail.subject, text: mail.text });
      return Promise.resolve(world.mailAnswer);
    },
    stopLink: (kind, address) => Promise.resolve(`https://desk.test/stop/${kind}/${address}`),
    publicUrl: 'https://desk.test',
    log: (event, detail) => void world.logs.push({ event, detail }),
    ...options.host,
  };

  /** Another life of the same object, as after a delivery: the same data, nothing of its memory. */
  const start = () => {
    const person = createPerson(
      sql,
      {
        now: () => world.now,
        newId: () => `id-${(ids += 1)}`,
        keep: (work) => {
          beside.add(work);
          void work.finally(() => beside.delete(work));
        },
        setAlarm: (at) => void (world.alarm = at),
        log: host.log,
      },
      host,
    );
    Object.assign(person.ports, options.ports);
    return person;
  };
  let person = start();
  if (options.opened !== false)
    person.open({
      email: 'jiwoo@example.com',
      locale: options.locale ?? 'ko',
      zone: options.zone ?? 'Asia/Seoul',
    });

  const self = {
    sql,
    db,
    host,
    platform,
    world,
    get person() {
      return person;
    },
    get core() {
      return person.core;
    },
    get ports() {
      return person.ports;
    },
    restart() {
      person = start();
    },
    /** Waits until nothing that was started beside is under way. */
    async calm() {
      while (beside.size > 0) await Promise.all([...beside]);
    },
    /** Moves the clock to a moment, ringing the alarm as often as it was set for on the way. */
    async until(moment: string | number) {
      const end = typeof moment === 'number' ? moment : Date.parse(moment);
      while (world.alarm !== null && world.alarm <= end) {
        world.now = Math.max(world.now, world.alarm);
        world.alarm = null;
        person.wake();
        await self.calm();
      }
      world.now = end;
    },
    async request<T = unknown>(
      route: string,
      input: { body?: unknown; query?: Record<string, string>; session?: string } = {},
    ): Promise<Omit<IPersonAnswer, 'body'> & { body: T }> {
      const [method = '', path = ''] = route.split(' ');
      return (await person.request({
        method,
        path,
        query: input.query ?? {},
        body: (input.body ?? {}) as Record<string, unknown>,
        session: input.session ?? 'session-1',
      })) as IPersonAnswer & { body: T };
    },
  };
  return self;
}
