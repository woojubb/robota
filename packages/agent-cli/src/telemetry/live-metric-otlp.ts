import { ValueType } from '@opentelemetry/api';
import type { HrTime } from '@opentelemetry/api';
import { ProtobufMetricsSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { AggregationTemporality, DataPointType } from '@opentelemetry/sdk-metrics';
import type { MetricData, ResourceMetrics } from '@opentelemetry/sdk-metrics';
import { calculateModelCost } from '@robota-sdk/agent-core';
import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';
import type { ILivePromptTracePort } from '@robota-sdk/agent-framework';
import { GEN_AI_SCHEMA_URL, projectLivePromptMetricSamples } from '@robota-sdk/agent-telemetry-otel';
import type { IOtelMetricSample, TOtelProjectionMode } from '@robota-sdk/agent-telemetry-otel';
import { aggregateMetricSamples } from './live-metric-genai.js';
import { createLiveTelemetryResource } from './live-resource.js';
import type { ILiveTelemetryResource } from './live-resource.js';
import { otlpProtobufRequestHeaders } from './live-otlp-headers.js';

const MAX_PENDING_BATCHES = 8;

function hrTime(milliseconds: number): HrTime {
  return [Math.floor(milliseconds / 1000), (milliseconds % 1000) * 1_000_000];
}

interface IMetricWindow {
  /** Unique per host exporter; concurrent CLI processes cannot write the same metric stream. */
  instanceId: string;
  resource?: ILiveTelemetryResource;
  startTime: HrTime;
  endTime: HrTime;
}

/**
 * Metric labels are opt-in (`PRODUCT_TELEMETRY_METRIC_ATTRIBUTES`, parsed by the CLI's config
 * boundary): `session` stamps `agent.session.id` on every datapoint; `provider`/`model` split
 * only provider-derived metrics into per-group datapoints keyed by the enabled id(s), using the
 * same `agent.provider.id`/`agent.model.id` keys as the matching trace spans.
 */
export type TLiveMetricAttribute = 'session' | 'provider' | 'model';

/**
 * Metric naming, parsed once at the config boundary from `PRODUCT_TELEMETRY_SEMCONV`. `agent` (the
 * default) is the export every collector has always seen; a GenAI mode adds the `gen_ai.*` metrics,
 * and `gen_ai` drops only the two `agent.*` token counters those metrics replace exactly.
 */
export interface ILiveMetricNaming {
  readonly semconv: TOtelProjectionMode;
  /** The product's own name on the agent, tool and root GenAI metrics. */
  readonly agentName?: string;
}

interface IProviderMetricGroup {
  readonly attributes: Record<string, string>;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  missingUsage: number;
  unpricedCalls: number;
  pricedCalls: number;
  estimatedCost: number;
  billedCalls: number;
  billedCost: number;
}

/**
 * The Robota-only ids a GenAI inference sample carries follow the same opt-ins as the `agent.*`
 * counters: an id nobody opted into is dropped before aggregation, so grouping follows what survives.
 */
function withOptInIds(sample: IOtelMetricSample, metricAttributes: ReadonlySet<TLiveMetricAttribute>): IOtelMetricSample {
  const { 'agent.provider.id': providerId, 'agent.model.id': modelId, ...rest } = sample.attributes;
  return { ...sample, attributes: {
    ...rest,
    ...(providerId !== undefined && metricAttributes.has('provider') ? { 'agent.provider.id': providerId } : {}),
    ...(modelId !== undefined && metricAttributes.has('model') ? { 'agent.model.id': modelId } : {}),
  } };
}

/** Delta sums describe this one prompt only; no resumed history is replayed or counted twice. */
export function projectLivePromptMetrics(
  batch: ILivePromptTraceBatch,
  window: IMetricWindow,
  metricAttributes: ReadonlySet<TLiveMetricAttribute> = new Set(),
  naming: ILiveMetricNaming = { semconv: 'agent' },
): ResourceMetrics {
  const { startTime, endTime } = window;
  const metrics: MetricData[] = [];
  const includeSession = metricAttributes.has('session');
  const sessionAttributes: Record<string, string> = includeSession ? { 'agent.session.id': batch.sessionId } : {};
  const addSum = (name: string, value: number, unit: string, valueType = ValueType.INT,
    attributes: Record<string, string> = {}, includeZero = false): void => {
    if (value < 0 || (value === 0 && !includeZero)) return;
    metrics.push({
      descriptor: { name, description: '', unit, valueType },
      aggregationTemporality: AggregationTemporality.DELTA,
      dataPointType: DataPointType.SUM,
      isMonotonic: true,
      dataPoints: [{ startTime, endTime, attributes: { ...sessionAttributes, ...attributes }, value }],
    });
  };

  addSum('agent.prompt.executions', 1, '1');
  addSum('agent.telemetry.tool_events_omitted', batch.omittedChildren.tool, '1');
  if (batch.omittedChildren.tool === 0) {
    addSum('agent.tool.body_completions', batch.children.filter((child) => child.kind === 'tool').length, '1');
  }
  addSum('agent.telemetry.provider_events_omitted', batch.omittedChildren.provider, '1');
  addSum('agent.telemetry.permission_events_omitted', batch.omittedChildren.permission, '1');
  if (batch.omittedChildren.permission === 0) {
    const decisionCounts = new Map<string, number>();
    for (const child of batch.children) {
      if (child.kind !== 'permission') continue;
      decisionCounts.set(child.decision.decision, (decisionCounts.get(child.decision.decision) ?? 0) + 1);
    }
    const dataPoints = [...decisionCounts]
      .filter(([, count]) => count > 0)
      .map(([decision, count]) => ({
        startTime, endTime,
        attributes: { ...sessionAttributes, 'agent.permission.decision': decision }, value: count,
      }));
    if (dataPoints.length > 0) metrics.push({
      descriptor: { name: 'agent.tool.permission_decisions', description: '', unit: '1', valueType: ValueType.INT },
      aggregationTemporality: AggregationTemporality.DELTA,
      dataPointType: DataPointType.SUM,
      isMonotonic: true,
      dataPoints,
    });
  }
  // The live trace port bounds its child list. A truncated list cannot prove a complete total.
  if (batch.omittedChildren.provider === 0) {
    const splitByProvider = metricAttributes.has('provider');
    const splitByModel = metricAttributes.has('model');
    const groups = new Map<string, IProviderMetricGroup>();
    const groupFor = (providerId: string | undefined, modelId: string | undefined): IProviderMetricGroup => {
      // A structured key, never a joined label: an id may itself contain ':', '/' or '.'.
      const key = JSON.stringify([
        ...(splitByProvider ? [providerId ?? null] : []),
        ...(splitByModel ? [modelId ?? null] : []),
      ]);
      let group = groups.get(key);
      if (!group) {
        const attributes: Record<string, string> = { ...sessionAttributes };
        if (splitByProvider && providerId !== undefined) attributes['agent.provider.id'] = providerId;
        if (splitByModel && modelId !== undefined) attributes['agent.model.id'] = modelId;
        group = {
          attributes, calls: 0, inputTokens: 0, outputTokens: 0,
          missingUsage: 0, unpricedCalls: 0, pricedCalls: 0, estimatedCost: 0,
          billedCalls: 0, billedCost: 0,
        };
        groups.set(key, group);
      }
      return group;
    };
    for (const child of batch.children) {
      if (child.kind !== 'provider' || child.trace.disposition !== 'invoked') continue;
      const call = child.trace;
      const group = groupFor(call.providerId, call.modelId);
      group.calls += 1;
      if (call.usageProvenance !== 'complete' ||
        call.promptTokens === undefined || call.completionTokens === undefined) {
        group.missingUsage += 1;
        continue;
      }
      group.inputTokens += call.promptTokens;
      group.outputTokens += call.completionTokens;
      if (call.billedCostUsd !== undefined) {
        if (Number.isFinite(call.billedCostUsd) && call.billedCostUsd >= 0) {
          group.billedCalls += 1;
          group.billedCost += call.billedCostUsd;
        } else {
          group.unpricedCalls += 1;
        }
        continue;
      }
      let cost = call.estimatedCostUsd;
      if (cost === undefined && call.modelId !== undefined) {
        cost = calculateModelCost(call.modelId, call.promptTokens, call.completionTokens, call);
      }
      if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) group.unpricedCalls += 1;
      else {
        group.pricedCalls += 1;
        group.estimatedCost += cost;
      }
    }
    const orderedGroups = [...groups.values()];
    const addGroupedSum = (
      name: string, unit: string, valueType: ValueType, selector: (group: IProviderMetricGroup) => number,
    ): void => {
      const dataPoints = orderedGroups
        .map((group) => ({ startTime, endTime, attributes: group.attributes, value: selector(group) }))
        .filter((point) => point.value > 0);
      if (dataPoints.length > 0) metrics.push({
        descriptor: { name, description: '', unit, valueType },
        aggregationTemporality: AggregationTemporality.DELTA,
        dataPointType: DataPointType.SUM,
        isMonotonic: true,
        dataPoints,
      });
    };
    addGroupedSum('agent.provider.calls', '1', ValueType.INT, (group) => group.calls);
    // `gen_ai.client.inference.usage.*` carries exactly these totals under the GenAI names.
    if (naming.semconv !== 'gen_ai') {
      addGroupedSum('agent.provider.input_tokens', '{token}', ValueType.INT, (group) => group.inputTokens);
      addGroupedSum('agent.provider.output_tokens', '{token}', ValueType.INT, (group) => group.outputTokens);
    }
    addGroupedSum('agent.provider.usage_unavailable_calls', '1', ValueType.INT, (group) => group.missingUsage);
    addGroupedSum('agent.provider.cost_unpriced_calls', '1', ValueType.INT, (group) => group.unpricedCalls);
    const addGroupedCost = (
      name: string,
      provenance: 'price-table-calculated' | 'provider-reported',
      callCount: (group: IProviderMetricGroup) => number,
      cost: (group: IProviderMetricGroup) => number,
    ): void => {
      const dataPoints = orderedGroups.filter((group) => callCount(group) > 0)
        .map((group) => ({
          startTime, endTime,
          attributes: { ...group.attributes, 'agent.cost.provenance': provenance },
          value: cost(group),
        }))
        .filter((point) => Number.isFinite(point.value) && point.value >= 0);
      if (dataPoints.length > 0) metrics.push({
        descriptor: { name, description: '', unit: 'USD', valueType: ValueType.DOUBLE },
        aggregationTemporality: AggregationTemporality.DELTA,
        dataPointType: DataPointType.SUM,
        isMonotonic: true,
        dataPoints,
      });
    };
    addGroupedCost('agent.provider.estimated_cost_usd', 'price-table-calculated',
      (group) => group.pricedCalls, (group) => group.estimatedCost);
    addGroupedCost('agent.provider.billed_cost_usd', 'provider-reported',
      (group) => group.billedCalls, (group) => group.billedCost);
  }
  const scope = { name: 'agent.live-prompt-metrics', version: '1' };
  // GenAI points carry the request model by convention, so that never depends on the `model` opt-in.
  // The Robota-only `agent.provider.id` / `agent.model.id` labels follow the same opt-ins as the `agent.*`
  // counters, so a provider split survives the counters `gen_ai` mode drops. The GenAI metrics get a scope
  // of their own that names the GenAI schema, as the spans do, so a backend can tell which convention they follow;
  // a batch that yields none (every child omitted and a root without a valid duration) sends no empty scope.
  const genAiMetrics = naming.semconv === 'agent' ? [] : aggregateMetricSamples(
    projectLivePromptMetricSamples(batch, {
      mode: naming.semconv, ...(naming.agentName ? { agentName: naming.agentName } : {}),
    }).map((sample) => withOptInIds(sample, metricAttributes)),
    sessionAttributes, startTime, endTime,
  );
  return {
    resource: resourceFromAttributes(window.resource?.attributes ?? {
      'service.instance.id': window.instanceId,
    }),
    scopeMetrics: [
      { scope, metrics },
      ...(genAiMetrics.length > 0 ? [{ scope: { ...scope, schemaUrl: GEN_AI_SCHEMA_URL }, metrics: genAiMetrics }] : []),
    ],
  };
}

async function sendMetrics(
  batch: ILivePromptTraceBatch, endpoint: string, window: IMetricWindow, headers: Headers | undefined,
  metricAttributes: ReadonlySet<TLiveMetricAttribute>, naming: ILiveMetricNaming,
): Promise<void> {
  const projected = projectLivePromptMetrics(batch, window, metricAttributes, naming);
  if (projected.scopeMetrics.every((scopeMetrics) => scopeMetrics.metrics.length === 0)) return;
  const body = ProtobufMetricsSerializer.serializeRequest(projected);
  if (!body || body.byteLength > 1_048_576) throw new Error('Invalid OTLP metric payload.');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: otlpProtobufRequestHeaders(headers),
    body: Buffer.from(body),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 200 ||
    !response.headers.get('content-type')?.startsWith('application/x-protobuf')) {
    throw new Error('OTLP collector rejected metrics.');
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > 65_536) throw new Error('OTLP metric response exceeded the size limit.');
      chunks.push(chunk);
    }
  }
  if (length > 0) {
    const decoded = ProtobufMetricsSerializer.deserializeResponse(Buffer.concat(chunks));
    if ((decoded.partialSuccess?.rejectedDataPoints ?? 0) > 0) {
      throw new Error('OTLP collector partially rejected metrics.');
    }
  }
}

/** The host owns delivery and drains it on exit; a failing collector never fails the turn. */
export function createNodeOtlpLiveMetricPort(
  endpoint: string,
  onFailure?: (code: 'projection-failed' | 'enqueue-failed' | 'delivery-failed') => void,
  resource: ILiveTelemetryResource = createLiveTelemetryResource(),
  /** Static headers prebuilt at startup; the sender's own content type always overrides them. */
  headers?: Headers,
  /** Parsed once at the config boundary from `PRODUCT_TELEMETRY_METRIC_ATTRIBUTES`; empty by default. */
  metricAttributes: ReadonlySet<TLiveMetricAttribute> = new Set(),
  /** Parsed once at the config boundary from `PRODUCT_TELEMETRY_SEMCONV`; `agent` by default. */
  naming: ILiveMetricNaming = { semconv: 'agent' },
): ILivePromptTracePort & { shutdown(): Promise<void> } {
  const pending: ILivePromptTraceBatch[] = [];
  let worker: Promise<void> | undefined;
  let closed = false;
  const instanceId = resource.instanceId;
  let previousEndMs: number | undefined;
  const reportFailure = (): void => {
    try { void Promise.resolve(onFailure?.('delivery-failed')).catch(() => undefined); }
    catch { /* diagnostics are isolated */ }
  };
  const drain = async (): Promise<void> => {
    while (pending.length > 0) {
      try {
        const endMs = Math.max(Date.now(), (previousEndMs ?? 0) + 1);
        const startMs = previousEndMs ?? endMs - 1;
        previousEndMs = endMs;
        await sendMetrics(pending.shift()!, endpoint, {
          instanceId, resource, startTime: hrTime(startMs), endTime: hrTime(endMs),
        }, headers, metricAttributes, naming);
      }
      catch {
        pending.length = 0;
        reportFailure();
      }
    }
  };
  const start = (): void => {
    if (worker || pending.length === 0) return;
    worker = drain().finally(() => {
      worker = undefined;
      start();
    });
  };
  return {
    ...(onFailure ? { onFailure } : {}),
    enqueue(batch) {
      if (closed || pending.length >= MAX_PENDING_BATCHES) throw new Error('Live metric queue unavailable.');
      pending.push(batch);
      start();
    },
    async shutdown() {
      closed = true;
      while (worker) await worker;
    },
  };
}
