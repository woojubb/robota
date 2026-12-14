/**
 * How a settled provider call becomes the persisted trace entry.
 *
 * The record contracts of `agent-interface` cannot name core's types, so they declare the usage and
 * the cost value again. The two constants below make the compiler hold the copies to core's: a
 * field added to one side and not the other fails this package's typecheck.
 */

import { foldCosts, isMintedSpanId, providerCallSpanId } from '@robota-sdk/agent-core';

import type {
  TCostTotal,
  TProviderCallObservation,
  TProviderCallUsage,
} from '@robota-sdk/agent-core';
import type {
  IProviderCallTraceEntry,
  TUsageCallUsage,
  TUsageCost,
} from '@robota-sdk/agent-interface/analytics';

export type TSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

/** `true` only while the record contract's usage and core's stay the same type. */
export const USAGE_MIRRORS_CORE: TSame<TUsageCallUsage, TProviderCallUsage> = true;
/** `true` only while the record contract's cost and core's cost total stay the same type. */
export const COST_MIRRORS_CORE: TSame<TUsageCost, TCostTotal> = true;

/**
 * The flat history entry for a timed provider call under the turn's prompt root, or undefined when
 * the call has no span of its own: a side call has no round, a managed request no interval, and a
 * call ID that does not yield a minted span ID has no span a provider could have been told about.
 * An invoked call carries the usage it stated and its own cost, folded from that one call. The
 * request ID is live-projection only and is not part of the persisted entry.
 */
export function toProviderCallTraceEntry(
  call: TProviderCallObservation,
  root: { readonly traceId: string; readonly spanId: string },
): { readonly data: IProviderCallTraceEntry; readonly requestId?: string } | undefined {
  if (call.kind !== 'call' || call.source.kind === 'side') return undefined;
  const spanId = providerCallSpanId(call.callId);
  if (!isMintedSpanId(spanId)) return undefined;
  const invoked = call.disposition === 'invoked' ? call : undefined;
  return {
    data: {
      traceId: root.traceId,
      parentSpanId: root.spanId,
      spanId,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      outcome: call.outcome,
      round: call.source.round,
      callId: call.callId,
      disposition: call.disposition,
      ...(invoked && {
        providerId: invoked.providerId,
        usage: invoked.usage,
        cost: foldCosts([invoked.cost]),
      }),
      ...(invoked?.modelId !== undefined && { modelId: invoked.modelId }),
    },
    ...(invoked?.requestId !== undefined && { requestId: invoked.requestId }),
  };
}
