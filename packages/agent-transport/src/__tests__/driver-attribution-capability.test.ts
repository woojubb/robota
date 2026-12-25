import { describe, expect, it, vi } from 'vitest';

import { createOutboundDelivery } from '../outbound-delivery.js';
import { subscribeSessionEvents } from '../session-events.js';

import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import type { IInteractiveSession, TDriverId } from '@robota-sdk/agent-interface/session';

/**
 * Why driver attribution is a REQUIRED member of the contract.
 *
 * With an optional `getActiveDriverId?()`, a consumer that wants the id or nothing reads
 * `session.getActiveDriverId?.() ?? undefined`, and gets the same `undefined` for two entirely
 * different situations:
 *
 * - the host DOES attribute turns and no driver is active right now, and
 * - the host does not implement attribution at all.
 *
 * The second silently loses every co-drive attribution, with no error, no log, and nothing a reader
 * or a test could use to tell it from the first. So a host either provides the capability or does
 * not claim the contract. These cases pin that the member is REQUIRED, which is what makes "no
 * active driver" the only thing `null` can mean.
 */
function hostWithAttribution(driverId: TDriverId | null): IInteractiveSession {
  // The conformant double, not another hand-rolled partial: a partial is not checked against the
  // real interface.
  return createTestInteractiveSession({
    getActiveDriverId: () => driverId,
    on: vi.fn(),
    off: vi.fn(),
  });
}

describe('driver attribution is a declared capability, not an optional call', () => {
  it('TYPE-LEVEL: a host that omits the attribution members does not satisfy the contract', () => {
    // Judged by `pnpm typecheck`, not by this assertion — `@ts-expect-error` fails the BUILD when the
    // error it expects does not occur.
    //
    // `Omit` rather than a hand-written object literal, deliberately. A literal missing the three
    // members is also missing the forty required ones, so `@ts-expect-error` would be satisfied by
    // the wrong error and the case would pass whether or not the three are required. This type
    // carries every other member and differs ONLY in the three.
    type OmitsAttribution = Omit<
      IInteractiveSession,
      'getActiveDriverId' | 'getPendingCount' | 'isInitialized'
    >;
    const host = {} as OmitsAttribution;
    // @ts-expect-error: the three are REQUIRED. If this ever compiles again the optionality
    // is back, and `undefined` means both "no active driver" and "cannot answer" once more.
    const asSession: IInteractiveSession = host;
    expect(asSession).toBeDefined();
  });

  it('stamps the active driver onto a turn-authored event', () => {
    const send = vi.fn();
    const session = hostWithAttribution('driver-7');
    subscribeSessionEvents(session, createOutboundDelivery(send, vi.fn()));

    const handler = vi.mocked(session.on).mock.calls.find(([name]) => name === 'user_message')?.[1];
    (handler as (content: string) => void)('hello');

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ driverId: 'driver-7' }));
  });

  it('omits the driver when the host attributes turns and none is active', () => {
    // `null` means exactly one thing: nobody is driving. "This host cannot answer the question" is
    // not something the contract lets a host say.
    const send = vi.fn();
    const session = hostWithAttribution(null);
    subscribeSessionEvents(session, createOutboundDelivery(send, vi.fn()));

    const handler = vi.mocked(session.on).mock.calls.find(([name]) => name === 'user_message')?.[1];
    (handler as (content: string) => void)('hello');

    expect(send).toHaveBeenCalledWith(expect.not.objectContaining({ driverId: expect.anything() }));
  });
});
