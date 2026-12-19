/** The outside world of a person's object, built from the Worker's configuration. */
import {
  addressDigest,
  createPlatform,
  createPushSender,
  normalizeEmail,
} from '@robota-sdk/service-kit';

import { stopToken } from '../api/stop-tokens';
import { directoryOf } from '../directory/stub';
import { within } from '../directory/within';
import type { IEnv } from '../env';
import { answerOf, handOver } from '../messages/mail/send';
import { createPlatformRuns } from '../platform-runs';
import type { IHost, IService } from './ports';

/** Both ids of the person an object belongs to. */
export interface IOwner {
  /** The object's own name, which only the directory knows. */
  person: string;
  /** What the platform knows the person by. */
  endUser: string;
}

/** An answer of the directory takes milliseconds; a turn must not hang on one that never comes. */
const DIRECTORY_LIMIT_MS = 10_000;

/** The directory as one person sees it. */
function createService(env: IEnv, owner: () => IOwner | undefined): IService {
  const ask = <T>(work: (directory: ReturnType<typeof directoryOf>) => Promise<T>) =>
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
    reserve: (input) =>
      ask<{ searches: number } | 'day_used'>(async (directory) => directory.reserve(input)),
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
  const platform = { baseUrl: env.PLATFORM_URL, key: env.PLATFORM_KEY };
  const push = createPushSender({
    publicKey: env.PUSH_PUBLIC_KEY,
    privateKey: env.PUSH_PRIVATE_KEY ?? '',
    subject: env.PUBLIC_URL,
  });
  return {
    person: () => owner()?.person ?? '',
    endUser: () => owner()?.endUser ?? '',
    platform: { ...createPlatform(platform), ...createPlatformRuns(platform) },
    service: createService(env, owner),
    push: (device, message) => push.send(device, message),
    pushKey: env.PUSH_PUBLIC_KEY,
    async mail(_kind, { stopLink, ...mail }) {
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
