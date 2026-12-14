import type { InteractiveSession } from '../interactive-session.js';
import type { TProviderCallObservation } from '@robota-sdk/agent-core';

/**
 * Deliver a provider call to a session whose `Session` is a test double. A real `Session` reports
 * its calls through the `onProviderCall` option the interactive session passes it; a double built
 * outside has no such option, so the call is handed to the interactive session's own handler.
 */
export function reportProviderCall(
  session: InteractiveSession,
  observation: TProviderCallObservation,
): void {
  (
    session as unknown as { execCtrl: { handleProviderCall(call: TProviderCallObservation): void } }
  ).execCtrl.handleProviderCall(observation);
}

/** A timed, invoked call with the facts a test varies; everything else is a plain success. */
export function invokedCall(
  fields: Partial<Extract<TProviderCallObservation, { disposition: 'invoked' }>> & {
    callId: string;
  },
): TProviderCallObservation {
  const at = new Date().toISOString();
  return {
    kind: 'call',
    source: { kind: 'round', round: 1 },
    startedAt: at,
    endedAt: at,
    outcome: 'success',
    disposition: 'invoked',
    providerId: 'openai',
    usage: { provenance: 'absent' },
    cost: { status: 'unknown', reason: 'not-reported' },
    ...fields,
  };
}
