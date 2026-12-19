/** The API over a real directory and real people's objects, each on a database of its own. */
import type { IMail } from '@robota-sdk/service-kit';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { createApi } from '..';
import { stage } from '../../__tests__/stage';
import { createDirectory, type TDirectory } from '../../directory/directory';
import type { IPersonRequest } from '../../person/routes';
import type { IDirectoryCalls, IPersonCalls } from '../deps';

export const SITE = 'https://desk.test';
export const SECRET = 's'.repeat(32);
export const CHECK_TOKEN = 'check-token';

interface IObject extends IPersonCalls {
  asked: IPersonRequest[];
  openings: unknown[];
}

/** Calls of another object are promises. */
function remote(directory: () => TDirectory): IDirectoryCalls {
  return new Proxy({} as IDirectoryCalls, {
    get:
      (_target, name: keyof TDirectory) =>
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
    busy: new Set<string>(),
    limited: [] as string[],
    logs: [] as string[],
  };
  let ids = 0;
  const directory = createDirectory(
    nodeSql().sql,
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
    const { person: inside } = stage({ opened: false });
    const object: IObject = {
      asked: [],
      openings: [],
      open(opening) {
        object.openings.push(opening);
        if (world.failOpen > 0) {
          world.failOpen -= 1;
          return Promise.reject(new Error('reset'));
        }
        return Promise.resolve(inside.open(opening));
      },
      request(request) {
        object.asked.push(request);
        return inside.request(request);
      },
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
      async ask(
        route: string,
        input: { body?: unknown; headers?: Record<string, string>; raw?: string } = {},
      ) {
        const [method = '', path = ''] = route.split(' ');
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
  return { world, directory, objects, api, browser };
}
