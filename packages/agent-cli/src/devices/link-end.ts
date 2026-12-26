import type { MeshLinkEndedError } from '@robota-sdk/agent-transport/webrtc';

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Before admission even a plain close can carry the only account of how far the link got. */
export function describeLinkEnd(error: MeshLinkEndedError | undefined): string {
  if (error === undefined) return 'the connection closed';
  if (error.end === 'stalled') return 'it stopped reading what was sent to it';
  const { cause } = error;
  if (cause !== undefined) return message(cause);
  if (error.stage === 'admitted' && error.end === 'closed') return 'the connection closed';
  return error.message;
}

/** A failed send can find the link already closed, or fail on a link that is still open. */
export function describeSendFailure(end: MeshLinkEndedError | undefined, error?: unknown): string {
  if (end === undefined && error !== undefined) return message(error);
  return `the link to the device closed: ${describeLinkEnd(end)}`;
}
