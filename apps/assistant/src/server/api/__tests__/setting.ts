/** The API over a real directory and real people's objects, each on a database of its own. */
import { hashToken, type IMail } from '@robota-sdk/service-kit';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { PERSON_HEADER } from '../../../shared/contract';
import { createApi } from '..';
import { stage } from '../../__tests__/stage';
import { createDirectory, type IDirectory } from '../../directory/directory';
import type { IPersonRequest } from '../../person/routes';
import type { IDirectoryObject, IPersonObject, TRemote } from '../../objects';

export const SITE = 'https://desk.test';
export const SECRET = 's'.repeat(32);
export const CHECK_TOKEN = 'check-token';

interface IObject extends TRemote<IPersonObject> {
  asked: IPersonRequest[];
  openings: unknown[];
  holdsData(): boolean;
}

/** Calls of another object are promises. */
function remote(directory: () => IDirectory): TRemote<IDirectoryObject> {
  return new Proxy({} as TRemote<IDirectoryObject>, {
    get:
      (_target, name: keyof IDirectory) =>
      async (...input: unknown[]): Promise<unknown> =>
        (directory()[name] as (...given: unknown[]) => unknown)(...input),
  });
}

export function setting(options: { signUp?: boolean; check?: boolean } = {}) {
  const world = {
    now: Date.parse('2026-12-19T00:41:00Z'),
    mails: [] as IMail[],
    refused: undefined as string | undefined,
    /** Openings of an object that fail, the next ones first. */
    failOpen: 0,
    /** Holds an opening back on its way to the object. */
    beforeOpen: undefined as (() => Promise<void>) | undefined,
    busy: new Set<string>(),
    limited: [] as string[],
    logs: [] as string[],
    /** By the names the platform knows them by: whose runs it was asked to delete. */
    forgotten: [] as string[],
  };
  let ids = 0;
  const { sql } = nodeSql();
  const directory = createDirectory(
    sql,
    {
      now: () => world.now,
      newId: () => `random-${(ids += 1)}`,
      setAlarm: () => undefined,
      log: (event) => void world.logs.push(event),
    },
    { units: 1_000, searches: 10 },
  );

  const objects = new Map<string, IObject>();
  function person(id: string): IObject {
    const known = objects.get(id);
    if (known) return known;
    let inside = stage({ opened: false, host: { person: () => id } }).person;
    const object: IObject = {
      asked: [],
      openings: [],
      async open(opening) {
        object.openings.push(opening);
        if (world.failOpen > 0) {
          world.failOpen -= 1;
          throw new Error('reset');
        }
        await world.beforeOpen?.();
        return inside.open(opening);
      },
      request(request) {
        object.asked.push(request);
        return inside.request(request);
      },
      erase() {
        inside = stage({ opened: false, host: { person: () => id } }).person;
        return Promise.resolve(true);
      },
      sessionEnded: () => Promise.resolve(),
      wake: () => Promise.resolve(),
      holdsData: () => inside.core.sql.all('SELECT name FROM sqlite_master').length > 0,
    };
    objects.set(id, object);
    return object;
  }
  const limiter = (name: string) => ({
    limit: ({ key }: { key: string }) => {
      world.limited.push(`${name} ${key}`);
      return Promise.resolve({ success: !world.busy.has(name) });
    },
  });

  const api = createApi({
    directory: remote(() => directory),
    person,
    secret: SECRET,
    ...(options.check === false ? {} : { checkToken: CHECK_TOKEN }),
    signUp: options.signUp !== false,
    codesFrom: 'codes@mail.test',
    sendCode: (mail) => {
      if (world.refused)
        return Promise.reject(Object.assign(new Error('no'), { code: world.refused }));
      world.mails.push(mail);
      return Promise.resolve();
    },
    limiters: {
      signIn: limiter('sign-in'),
      mail: limiter('mail'),
      say: limiter('say'),
      api: limiter('api'),
    },
    showCodes: false,
    show: () => undefined,
    now: () => world.now,
    log: (event, detail) => void world.logs.push(`${event} ${JSON.stringify(detail)}`),
  });

  /** A browser: it keeps its cookie and asks from the service's own pages. */
  function browser(network = '203.0.113.7') {
    const self = {
      cookie: '',
      async person() {
        const token = self.cookie.split('=')[1] ?? '';
        return directory.getSession(await hashToken(SECRET, token), world.now)?.userId;
      },
      async ask(
        route: string,
        input: { body?: unknown; headers?: Record<string, string>; raw?: string } = {},
      ) {
        const [method = '', path = ''] = route.split(' ');
        // What the pages learn from `/start` and send along from then on.
        const isOfPerson =
          /^(?:(?!GET \/api\/me\/start$)\S+ \/api\/me\/|DELETE \/api\/(?:account|session)$)/u;
        const named = isOfPerson.test(route) ? await self.person() : undefined;
        const body =
          input.raw ?? (input.body === undefined ? undefined : JSON.stringify(input.body));
        const response = await api(
          new Request(SITE + path, {
            method,
            headers: {
              'cf-connecting-ip': network,
              'sec-fetch-site': 'same-origin',
              ...(self.cookie ? { cookie: self.cookie } : {}),
              ...(body === undefined ? {} : { 'content-type': 'application/json' }),
              ...(named ? { [PERSON_HEADER]: named } : {}),
              ...input.headers,
            },
            ...(body === undefined ? {} : { body }),
          }),
        );
        const set = response.headers.get('set-cookie');
        if (set) self.cookie = /Max-Age=0/u.test(set) ? '' : (set.split(';')[0] ?? '');
        const text = await response.text();
        return {
          status: response.status,
          headers: response.headers,
          text,
          json: (text.startsWith('{') ? JSON.parse(text) : undefined) as Record<string, unknown>,
        };
      },
      async signIn(email: string, more: Record<string, unknown> = {}) {
        world.now += 61_000;
        const { json } = await self.ask('POST /api/session/code', {
          body: { email, locale: 'ko' },
        });
        const code = /\b\d{6}\b/u.exec(world.mails.at(-1)?.text ?? '')?.[0];
        return self.ask('POST /api/session', {
          body: {
            email,
            requestId: json['requestId'],
            code,
            locale: 'ko',
            zone: 'Asia/Seoul',
            ...more,
          },
        });
      },
    };
    return self;
  }
  /** Does the errands of the directory that are due. */
  const work = () =>
    directory.work({
      person,
      platform: {
        deleteEndUserRuns: (who) => {
          world.forgotten.push(who);
          return Promise.resolve({ deleted: 0, stopping: 0, more: false });
        },
      },
    });
  const codesKept = () => sql.all('SELECT 1 FROM codes').length;
  return { world, directory, objects, api, browser, work, codesKept };
}
