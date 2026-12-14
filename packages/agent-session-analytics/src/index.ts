// @robota-sdk/agent-session-analytics
//
// Session-log timing and usage analysis and reporting. Pure analysis over canonical session
// records — no file I/O, no process concerns. Composition (loading records, writing output) lives
// in the caller.

export type {
  TSessionAnalysisInput,
  TIntervalKind,
  ITimingInterval,
  ITimingStats,
  ISessionTimingReport,
  IAggregateReport,
} from './types.js';

export { analyzeSession, aggregateReports, computeTimingIntervals, gapMs } from './analyze.js';
export { formatSingleSession, formatAggregateReport, formatUsageReport } from './report.js';

// Source-attributed token-usage analysis.
export { summarizeUsageBySource } from './usage.js';
export { decodeUsageObservation, decodeProviderCallTrace } from './usage-decode.js';
export { summarizePersonalUsage } from './personal-usage.js';
export { createOtlpUsageSnapshot } from './otlp-usage-snapshot.js';
export { createOtlpPromptRootTraces } from './otlp-prompt-root-traces.js';
export { createOtlpPromptEvents } from './otlp-prompt-events.js';
export { formatPersonalUsageReport } from './personal-usage-format.js';
export { formatMicroUsd, formatUsageCost } from './usage-cost.js';
export type { IPersonalUsageSnapshot } from './personal-usage.js';
export type {
  IPersonalUsageReport,
  IPersonalUsageRequest,
} from '@robota-sdk/agent-interface/analytics';
export type {
  TUsageAnalysisInput,
  IUsageSourceTotals,
  IUsageBySourceReport,
  IRunTraceSpan,
  IRunTraceTurn,
} from './usage.js';
