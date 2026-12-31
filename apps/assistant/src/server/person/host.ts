/** The outside world of a person's object, built from the Worker's configuration. */
import { PlatformClient, type ISubmitRunBody } from '@robota-sdk/agent-platform/client';
import { AGENT_RUN, type IAgentRunRequest } from '@robota-sdk/agent-platform-robota/contract';
import { addressDigest, createPushSender, normalizeEmail } from '@robota-sdk/service-kit';

import { stopToken } from '../api/stop-tokens';
import { createTemporarySearch } from '../data/temporary-search';
import { CHECK_ADDRESS } from '../directory/people';
import { within } from '../directory/within';
import type { IEnv } from '../env';
import { answerOf, handOver } from '../messages/mail/send';
import { directoryOf, type IDirectoryObject, type IOwner, type TRemote } from '../objects';
import { remoteBrowser } from '../remote-browser';
import type { IHost, IService } from './ports';

/** An answer of the directory takes milliseconds; a turn must not hang on one that never comes. */
const DIRECTORY_LIMIT_MS = 10_000;
/** How long a push service keeps a notification for a browser that is not there. */
const PUSH_KEPT_SECONDS = 3_600;

/** The directory as one person sees it. */
function createService(env: IEnv, owner: () => IOwner | undefined): IService {
  const ask = <T>(work: (directory: TRemote<IDirectoryObject>) => Promise<T>) =>
    within(DIRECTORY_LIMIT_MS, work(directoryOf(env)));
  const person = () => owner()?.person ?? '';
  let wanted: number | null = null;
  let telling: Promise<void> | undefined;
  /** Calls may overtake each other on the way, so one goes out at a time and the last word is told. */
  async function tell(): Promise<void> {
    let at: number | null;
    do {
      at = wanted;
      await ask((directory) => directory.expect(person(), at));
    } while (at !== wanted);
  }
  return {
    reserve: (input) => ask((directory) => directory.reserve(input)),
    settle: (input) => ask((directory) => directory.settle(input)),
    take: (what) => ask((directory) => directory.take(what)),
    async stopped(address) {
      const digest = await addressDigest(env.SESSION_SECRET, normalizeEmail(address) ?? address);
      return ask((directory) => directory.stopped(digest));
    },
    expect(at) {
      wanted = at;
      telling ??= tell().finally(() => (telling = undefined));
      return telling;
    },
  };
}

const TELL_AGAIN_MS = 60_000;

/**
 * Sets the object's alarm and tells the directory of it, which notices when it does not ring. When the
 * directory did not hear it, the object wakes a minute later, or at its own time if that is sooner, and
 * waking says it again.
 */
export function createAlarm(world: {
  now(): number;
  set(at: number | null): void;
  expect(at: number | null): Promise<void>;
  keep(work: Promise<void>): void;
  log(event: string, detail: Record<string, unknown>): void;
}): (at: number | null) => void {
  let next: number | null = null;
  return (at) => {
    next = at;
    world.set(at);
    world.keep(
      world.expect(at).catch(() => {
        world.log('failed', { what: 'expect' });
        const again = world.now() + TELL_AGAIN_MS;
        if (next === null || next > again) world.set(again);
      }),
    );
  };
}

export function createHost(
  env: IEnv,
  owner: () => IOwner | undefined,
  log: (event: string, detail: Record<string, unknown>) => void,
): IHost {
  const push = createPushSender({
    publicKey: env.PUSH_PUBLIC_KEY,
    privateKey: env.PUSH_PRIVATE_KEY ?? '',
    subject: env.PUBLIC_URL,
  });
  const browser = remoteBrowser(env.PRIVATE_BROWSER);
  const platform = new PlatformClient({
    baseUrl: env.PLATFORM_URL,
    token: env.PLATFORM_KEY,
    async fetch(input, init) {
      // Only the server-composed submission can carry the grant. Never store it in the run.
      const access = env.TEST_BROWSER_ACCESS;
      if (access && init?.method === 'PUT' && typeof init.body === 'string') {
        const body = JSON.parse(init.body) as ISubmitRunBody;
        const request = body.request as IAgentRunRequest | undefined;
        if (body.capability === AGENT_RUN && request?.web?.browserHost === 'test') {
          const url = new URL(String(input));
          if (
            !body.endUserId || body.endUserId !== owner()?.endUser ||
            !/^[A-Za-z0-9_-]{43}$/u.test(access) ||
            url.protocol !== 'https:' || url.origin !== new URL(env.PLATFORM_URL).origin ||
            !/^\/v1\/runs\/[^/]+$/u.test(url.pathname)
          ) throw new Error('Test browser unavailable');
          const headers = new Headers(init.headers);
          headers.set('x-robota-browser-access', access);
          // This Worker date accepts manual redirects. Never forward the grant or trust a redirect body.
          const response = await fetch(input, { ...init, redirect: 'manual', headers });
          if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel();
            throw new Error('Test browser unavailable');
          }
          return response;
        }
      }
      return fetch(input, init);
    },
  });
  return {
    ...(browser ? { remoteBrowser: browser } : {}),
    async sessionCurrent(session) {
      const current = await within(
        DIRECTORY_LIMIT_MS,
        directoryOf(env).getSession(session, Date.now()),
      );
      return current !== undefined && current.userId === owner()?.person;
    },
    person: () => owner()?.person ?? '',
    endUser: () => owner()?.endUser ?? '',
    testBrowserAllowed(email) {
      const account = owner();
      if (!account?.person?.trim() || !account.endUser?.trim()) return false;
      if (!/^[A-Za-z0-9_-]{43}$/u.test(env.TEST_BROWSER_ACCESS ?? '')) return false;
      // An explicit shutdown must also stop accounts on the original list.
      if (env.TEST_BROWSER_AUDIENCE !== undefined) return env.TEST_BROWSER_AUDIENCE === 'signed-in';
      return env.TEST_BROWSER_USERS?.split(',').some((entry) => {
        const id = entry.trim();
        return id === 'delivery-check' ? email === CHECK_ADDRESS : id === account.endUser;
      }) ?? false;
    },
    platform,
    resources: {
      newId: () => crypto.randomUUID(),
      record: (event) => platform.recordResource(event),
    },
    service: createService(env, owner),
    ...(env.TEMPORARY_SEARCH === '1' && env.BRAVE_SEARCH_KEY?.trim()
      ? { temporarySearch: createTemporarySearch(env.BRAVE_SEARCH_KEY) }
      : {}),
    push: (device, message) =>
      push.send(device, message, {
        keptSeconds: PUSH_KEPT_SECONDS,
        urgency: 'high',
        topic: `pos-${message.pos}`,
      }),
    pushKey: env.PUSH_PUBLIC_KEY,
    async mail(_kind, { stopLink, ...mail }) {
      if (!env.POST && mail.to !== CHECK_ADDRESS) return 'later';
      try {
        // With these two a mail program offers to stop such mails by itself.
        const headers = {
          'List-Unsubscribe': `<${stopLink}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        };
        await handOver(env.POST, { ...mail, headers, from: env.POST_FROM });
        return 'taken';
      } catch (error) {
        const answer = answerOf(error);
        log('mail failed', { answer });
        return answer;
      }
    },
    async stopLink(kind, address) {
      const whom =
        kind === 'reminders'
          ? (owner()?.person ?? '')
          : await addressDigest(env.SESSION_SECRET, normalizeEmail(address) ?? address);
      const token = await stopToken(env.SESSION_SECRET, { kind, whom });
      return new URL(`/api/stops/${token}`, env.PUBLIC_URL).href;
    },
    publicUrl: env.PUBLIC_URL,
    log,
  };
}
