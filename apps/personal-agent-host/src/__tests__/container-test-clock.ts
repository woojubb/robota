import type { IContainerRuntimeOptions } from '../runtime/container/backend.js';
import { EngineClient, type IEngineCall } from '../runtime/container/engine-client.js';
import type { FakeEngine } from './fake-engine.js';

/** A clock that only `sleep` moves, so a bound ends after a number of polls and never by a slow call. */
export function manualClock(): Required<Pick<IContainerRuntimeOptions, 'now' | 'sleep'>> {
  let now = Date.UTC(2026, 0, 1);
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
}

/**
 * Speaks to the fake engine without the client's socket timeouts. Those run on real time, also when
 * the runtime computed them from the manual clock.
 */
class UntimedEngineClient extends EngineClient {
  constructor(fake: FakeEngine) {
    super({ endpoint: fake.endpoint, timeoutMs: 0 });
  }

  override text(method: string, path: string, call: IEngineCall = {}): Promise<string> {
    return super.text(method, path, { ...call, timeoutMs: 0 });
  }
}

export function untimedEngine(fake: FakeEngine): EngineClient {
  return new UntimedEngineClient(fake);
}
