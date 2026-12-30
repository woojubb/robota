import type { HrTime } from '@opentelemetry/api';
import type { ILivePromptDurationTotal, ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';
import { projectLivePromptTrace } from '@robota-sdk/agent-telemetry-otel';

export function hrTime(time: string | number): HrTime {
  const milliseconds = typeof time === 'string' ? Date.parse(time) : time;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
    throw new Error('Invalid live telemetry timestamp.');
  }
  return [Math.floor(milliseconds / 1000), (milliseconds % 1000) * 1_000_000];
}

/** Only format totals the SDK has already validated and emitted on the root span. */
export function consoleTimingTotals(batch: ILivePromptTraceBatch) {
  if (batch.timingTotals === undefined) return undefined;
  // Totals cover omitted children too. Do not project or inspect individual child payloads here.
  const { schemaVersion, sessionId, turnId, root, timingTotals, omittedChildren } = batch;
  const { attributes } = projectLivePromptTrace(
    { schemaVersion, sessionId, turnId, root, timingTotals, omittedChildren, children: [] },
    { mode: 'agent' },
  ).root;
  function total(kind: 'provider' | 'tool' | 'queue'): ILivePromptDurationTotal | undefined {
    const durationMs = attributes[`agent.timing.${kind}.duration_ms`];
    const samples = attributes[`agent.timing.${kind}.samples`];
    const invalid = attributes[`agent.timing.${kind}.invalid`];
    if (typeof durationMs === 'number' && typeof samples === 'number' && typeof invalid === 'number') {
      return { durationMs, samples, invalid };
    }
    return undefined;
  }
  const provider = total('provider');
  const tool = total('tool');
  const queued = total('queue');
  const admissionStarted = attributes['agent.timing.queue.admission_started'];
  const notDispatched = attributes['agent.timing.queue.not_dispatched'];
  const queue = queued && typeof admissionStarted === 'number' && typeof notDispatched === 'number'
    ? { ...queued, admissionStarted, notDispatched }
    : undefined;
  if (!provider && !tool && !queue) return undefined;
  return { ...(provider && { provider }), ...(tool && { tool }), ...(queue && { queue }) };
}
