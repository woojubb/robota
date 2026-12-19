/** The outside world of a person's object, built from the Worker's configuration. */
import { createPlatform, type ISql } from '@robota-sdk/service-kit';

import type { IEnv } from '../env';
import type { IHost } from './ports';

export function createHost(
  env: IEnv,
  _sql: ISql,
  log: (event: string, detail: Record<string, unknown>) => void,
): IHost {
  return {
    person: () => '',
    endUser: () => '',
    platform: createPlatform({ baseUrl: env.PLATFORM_URL, key: env.PLATFORM_KEY }),
    service: {
      reserve: () => Promise.resolve('day_used'),
      settle: () => Promise.resolve(),
      take: () => Promise.resolve(false),
      stopped: () => Promise.resolve(false),
      expect: () => Promise.resolve(),
    },
    push: () => Promise.resolve('refused'),
    pushKey: env.PUSH_PUBLIC_KEY,
    mail: () => Promise.resolve('refused'),
    stopLink: () => Promise.resolve(env.PUBLIC_URL),
    publicUrl: env.PUBLIC_URL,
    log,
  };
}
