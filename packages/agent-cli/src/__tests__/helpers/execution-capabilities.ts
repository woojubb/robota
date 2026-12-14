import type { IExecutionCapabilities } from '@robota-sdk/agent-core';

/** What a session on a plain model-step provider offers, for the fake sessions of protocol tests. */
export const MODEL_STEP_CAPABILITIES: IExecutionCapabilities = {
  modelRequests: true,
  requestOptions: true,
  replyStreaming: true,
  compaction: true,
  reconfiguration: true,
  parkedApprovals: true,
  continuation: 'history',
};
