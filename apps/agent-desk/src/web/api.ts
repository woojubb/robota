import { ask, failureOf as codeOf, type IAskOptions } from '@robota-sdk/service-kit/web';

import type { ITurnView, TErrorCode } from '../shared/contract';

/** Why a request did not work: the server's code, or `offline` when it was never answered. */
export type TFailure = TErrorCode | 'offline';

export const failureOf = codeOf as (error: unknown) => TFailure;

let signedOutListener: (() => void) | undefined;
/** Tells the page once the server no longer knows the person, whichever request found out. */
export function onSignedOut(listener: (() => void) | undefined): void {
  signedOutListener = listener;
}

export async function call<T>(method: string, path: string, options?: IAskOptions): Promise<T> {
  try {
    return await ask<T>(method, path, options);
  } catch (error) {
    if (failureOf(error) === 'signed_out') signedOutListener?.();
    throw error;
  }
}

/** How long the server may hold a read open while nothing changes. */
const TURN_WAIT_SECONDS = 20;

/** Where a conversation sends its messages: a published agent's visitors, or the owner trying it. */
export const visitorPath = (slug: string) => `/public/${encodeURIComponent(slug)}/messages`;
export const tryPath = (agentId: string) => `/agents/${encodeURIComponent(agentId)}/try`;

/** The three requests a conversation makes; the path decides who is talking to which agent. */
export function turnPort(sayPath: string) {
  const turn = (id: string) => `/turns/${encodeURIComponent(id)}`;
  return {
    say: (body: object, signal: AbortSignal) => call<ITurnView>('POST', sayPath, { body, signal }),
    read: (id: string, signal: AbortSignal) =>
      call<ITurnView>('GET', `${turn(id)}?wait=${TURN_WAIT_SECONDS}`, { signal }),
    decide: (id: string, body: object, signal: AbortSignal) =>
      call<ITurnView>('POST', `${turn(id)}/decision`, { body, signal }),
  };
}
