/**
 * What a device mesh test follows: the clock its nodes pace and bound their attempts by, which
 * stands still until the test lets time pass, and the next event of a node or a link.
 */
import { vi } from 'vitest';

import type { DeviceMeshNode, IDeviceMeshLink, IDeviceMeshRefusal } from '../device-mesh-node.js';

/** At most one attempt per pair in this time. */
export const PACE_MS = 1_000;
/** How long an attempt has, and `connect` waits for one to begin, when nobody says otherwise. */
export const CONNECT_MS = 20_000;
/** How long a closed link holds its channel open for what it sent last. */
export const CLOSE_GRACE_MS = 250;

export function holdClock(): void {
  // Not `setImmediate`: it is what tells that everything already under way in this process is done.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

/** Run what closed links left for their grace, and give the real clock back. */
export function releaseClock(): void {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

/** Everything delivered so far in this process is handled. */
export function settled(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Let `ms` pass, and what it sets off in this process be handled. */
export async function pass(ms: number): Promise<void> {
  await settled();
  await vi.advanceTimersByTimeAsync(ms);
  await settled();
}

export function nextMessage(link: IDeviceMeshLink): Promise<string> {
  return new Promise((resolve) => {
    const off = link.onMessage((body) => {
      off();
      resolve(body);
    });
  });
}

export function nextLink(node: DeviceMeshNode): Promise<IDeviceMeshLink> {
  return new Promise((resolve) => node.onLink(resolve));
}

export function nextRefusal(node: DeviceMeshNode): Promise<IDeviceMeshRefusal> {
  return new Promise((resolve) => node.onRefusal(resolve));
}
