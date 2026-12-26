import type { MeshLinkEndedError } from '@robota-sdk/agent-transport/webrtc';

/**
 * Why a device link ended, in the operator's words: what caused it when something did, else the
 * link's own account of how far it got. An end called `closed` keeps that account too, because a
 * connection that failed under the link ends as `closed` and says so nowhere else.
 */
export function describeLinkEnd(error: MeshLinkEndedError): string {
  const { cause } = error;
  if (cause === undefined) return error.message;
  return cause instanceof Error ? cause.message : String(cause);
}
