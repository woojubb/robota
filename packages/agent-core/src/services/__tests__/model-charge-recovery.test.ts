import { describe, expect, it } from 'vitest';

import { recoverToolBatch } from '../execution-recovery-state';

import type { TExecutionJournalRecord } from '../../interfaces/execution-journal';

const checkpoint = {
  version: 1 as const,
  effectAdmission: 'required' as const,
  messages: [],
  round: 1,
  contextLimit: 1000,
  cumulativeInputTokens: 0,
  sameToolInputCounts: [] as Array<[string, number]>,
};

const route = { executionId: 'run', providerId: 'fixture', modelId: 'fixture' };

const request = (callId: string): TExecutionJournalRecord => ({
  ...route,
  recordId: `${callId}:request`,
  callId,
  kind: 'model-request',
  messages: [],
  options: {},
  checkpoint,
});

const response = (callId: string): TExecutionJournalRecord => ({
  ...route,
  recordId: `${callId}:response`,
  callId,
  kind: 'model-response',
  response: {
    id: `${callId}-response`,
    role: 'assistant',
    state: 'complete',
    timestamp: new Date(0),
    content: 'done',
  },
});

const charge = (callId: string): TExecutionJournalRecord => ({
  ...route,
  recordId: `${callId}:charge`,
  callId,
  kind: 'model-charge',
  cost: { status: 'billed', amountMicroUsd: 12 },
});

describe('a journal that holds the cost of its calls', () => {
  it('recovers the call whose charge follows its response', () => {
    const batch = recoverToolBatch([request('a'), response('a'), charge('a')], 'run', 'a', false);
    expect(batch.response.content).toBe('done');
  });

  it('recovers the latest call when an earlier call settled its charge after the later request began', () => {
    const batch = recoverToolBatch(
      [request('a'), response('a'), request('b'), charge('a'), response('b'), charge('b')],
      'run',
      'b',
      false,
    );
    expect(batch.response.id).toBe('b-response');
  });
});
