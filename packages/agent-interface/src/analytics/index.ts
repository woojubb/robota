// @robota-sdk/agent-interface/analytics

// ── Usage and run-trace contracts ───
export type {
  IUsageSource,
  TUsageCost,
  TUsageCallUsage,
  IUsageSnapshot,
  ISpanEntry,
  IUsageSourceTotals,
  IRunTraceSpan,
  IRunTraceTurn,
  IUsageBySourceReport,
  IUsageObservation,
  IUsageModelShare,
  IProviderCallTraceEntry,
  IToolBodyTraceEntry,
  IToolPermissionDecisionEntry,
  ILivePromptTraceBatch,
  ILivePromptDurationTotal,
  ILivePromptQueueSummary,
  ILivePromptTimingTotals,
  TUsageSurface,
  IPersonalUsageRequest,
  IPersonalUsageTotals,
  IPersonalUsageDimension,
  IPersonalUsageActivity,
  IPersonalUsageDay,
  IPersonalUsageCoverage,
  IPersonalUsageReport,
} from './usage-contracts.js';

// ── Opt-in live prompt, response and tool content, carried beside the content-free trace ───
export type {
  TLivePromptContentKind,
  ILivePromptContentPolicy,
  ILivePromptContentItem,
  ILivePromptContentBatch,
  ILivePromptContentToolRef,
  TLivePromptContentOmitted,
} from './live-content-contracts.js';
