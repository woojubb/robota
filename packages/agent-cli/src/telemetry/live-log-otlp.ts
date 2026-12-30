import { TraceFlags } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { ProtobufLogsSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import type { ReadableLogRecord } from '@opentelemetry/sdk-logs';
import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';
import type { ILivePromptTracePort } from '@robota-sdk/agent-framework';
import { createLiveTelemetryResource, safeLiveProviderRequestId, safeLiveToolCallId } from './live-resource.js';
import type { ILiveTelemetryResource } from './live-resource.js';
import { createLivePromptQueue, type TLivePromptFailure } from './live-delivery.js';
import { postOtlp } from './live-otlp-http.js';
import { hrTime } from './live-timing.js';

/** Only canonical completion facts cross the log boundary; no message or tool body is serialized. */
export function projectLivePromptLogs(
  batch: ILivePromptTraceBatch, observedAt: Date,
  identity: ILiveTelemetryResource = createLiveTelemetryResource(),
): ReadableLogRecord[] {
  const resource = resourceFromAttributes(identity.attributes);
  const instrumentationScope = { name: 'agent.live-prompt-logs', version: '1' };
  const hrTimeObserved = hrTime(observedAt.toISOString());
  const record = (
    eventName: 'agent.prompt_execution.completed' | 'agent.provider_call.completed' |
      'agent.tool_body.completed' | 'agent.tool_permission.decided',
    outcome: ILivePromptTraceBatch['root']['outcome'],
    endedAt: string,
    spanId: string,
    attributes: Record<string, string | number>,
    severityOverride?: 'INFO' | 'WARN',
  ): ReadableLogRecord => ({
    hrTime: hrTime(endedAt), hrTimeObserved,
    spanContext: { traceId: batch.root.traceId, spanId, traceFlags: TraceFlags.NONE },
    eventName,
    severityNumber: severityOverride === 'INFO' ? SeverityNumber.INFO
      : severityOverride === 'WARN' ? SeverityNumber.WARN
      : outcome === 'success' ? SeverityNumber.INFO
      : outcome === 'failure' ? SeverityNumber.ERROR : SeverityNumber.WARN,
    severityText: severityOverride ??
      (outcome === 'success' ? 'INFO' : outcome === 'failure' ? 'ERROR' : 'WARN'),
    resource, instrumentationScope, attributes, droppedAttributesCount: 0,
  });
  const logs: ReadableLogRecord[] = [];
  for (const child of batch.children) {
    if (child.kind === 'provider') {
      if (child.trace.disposition !== 'invoked') continue;
      const providerRequestId = safeLiveProviderRequestId(child.trace.providerRequestId);
      logs.push(record('agent.provider_call.completed', child.trace.outcome,
        child.trace.endedAt, child.trace.spanId, {
          'agent.provider.outcome': child.trace.outcome,
          ...(providerRequestId ? { 'agent.provider.request_id': providerRequestId } : {}),
        }));
    } else if (child.kind === 'tool') {
      const toolCallId = safeLiveToolCallId(child.trace.toolCallId);
      logs.push(record('agent.tool_body.completed', child.trace.outcome,
        child.trace.endedAt, child.trace.spanId, {
          'agent.tool.outcome': child.trace.outcome,
          ...(toolCallId ? { 'agent.tool.call_id': toolCallId } : {}),
        }));
    } else {
      const toolCallId = safeLiveToolCallId(child.decision.toolCallId);
      logs.push(record('agent.tool_permission.decided', 'success',
        child.decision.decidedAt, batch.root.spanId, {
          'agent.permission.decision': child.decision.decision,
          ...(toolCallId ? { 'agent.tool.call_id': toolCallId } : {}),
        }, child.decision.decision === 'allowed' ? 'INFO' : 'WARN'));
    }
  }
  logs.push(record('agent.prompt_execution.completed', batch.root.outcome,
    batch.root.endedAt, batch.root.spanId, {
      'agent.prompt.outcome': batch.root.outcome,
      ...(batch.omittedChildren.provider > 0
        ? { 'agent.telemetry.omitted_provider_events': batch.omittedChildren.provider } : {}),
      ...(batch.omittedChildren.tool > 0
        ? { 'agent.telemetry.omitted_tool_events': batch.omittedChildren.tool } : {}),
      ...(batch.omittedChildren.permission > 0
        ? { 'agent.telemetry.omitted_permission_events': batch.omittedChildren.permission } : {}),
    }));
  return logs;
}

async function sendLogs(
  batch: ILivePromptTraceBatch, endpoint: string, resource: ILiveTelemetryResource, headers: Headers | undefined,
): Promise<void> {
  const body = ProtobufLogsSerializer.serializeRequest(projectLivePromptLogs(batch, new Date(), resource));
  await postOtlp('logs', endpoint, headers, body);
}

/** One bounded host-owned queue; collector failures never change prompt settlement. */
export function createNodeOtlpLiveLogPort(
  endpoint: string,
  onFailure?: (code: TLivePromptFailure) => void,
  resource: ILiveTelemetryResource = createLiveTelemetryResource(),
  /** Static headers prebuilt at startup; the sender's own content type always overrides them. */
  headers?: Headers,
): ILivePromptTracePort & { shutdown(): Promise<void> } {
  return createLivePromptQueue('log', (batch) => sendLogs(batch, endpoint, resource, headers), onFailure);
}
