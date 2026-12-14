import { describe, expect, it, vi } from 'vitest';
import { ConversationAgent, readCallUsage, withCommittedUsage } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import type {
  IExecutionJournal,
  IRecoverableExecutionJournal,
  TExecutionJournalRecord,
  TProviderCallCost,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { ModelCallIntent, TurnServices, UsageReport } from '@robota-sdk/agent-roundtable';
import { meterJournal, meterRecoverableJournal } from './metering-journal';

function services(): TurnServices & {
  admitted: ModelCallIntent[];
  recorded: UsageReport[];
} {
  const admitted: ModelCallIntent[] = [];
  const recorded: UsageReport[] = [];
  return {
    admitted,
    recorded,
    admitModelCall: vi.fn(async (call: ModelCallIntent) => {
      admitted.push(call);
    }),
    recordUsage: vi.fn(async (report: UsageReport) => {
      recorded.push(report);
    }),
    admitToolEffect: vi.fn(async () => {}),
  };
}

/** A reply carrying the usage core commits on a journaled response. */
function committed(usage: unknown): TUniversalMessage {
  return withCommittedUsage(response(), readCallUsage(usage));
}

function response(overrides: Partial<TUniversalMessage> = {}): TUniversalMessage {
  return {
    id: 'resp-1',
    role: 'assistant',
    content: 'hi',
    state: 'complete',
    timestamp: new Date('2024-01-01T00:00:00.000Z'),
    ...overrides,
  } as TUniversalMessage;
}

/** The identity fields every `model-*` record shares; each call site adds its own `kind`. */
function modelIdentity() {
  return {
    recordId: 'r1',
    executionId: 'exec-1',
    callId: 'call-1',
    providerId: 'anthropic',
    modelId: 'claude',
  };
}

/** The record core writes once a call's cost is final; the call's report waits for it. */
function chargeRecord(cost: TProviderCallCost = { status: 'unknown', reason: 'no-rate' }) {
  return { ...modelIdentity(), recordId: 'r1:charge', kind: 'model-charge' as const, cost };
}

function modelRequestRecord(): TExecutionJournalRecord {
  return { ...modelIdentity(), kind: 'model-request', messages: [], options: {} };
}

describe('meterJournal (non-recoverable)', () => {
  it('admits a model-request before appending it to the inner journal', async () => {
    const svc = services();
    const order: string[] = [];
    const inner: IExecutionJournal = {
      append: vi.fn(async () => {
        order.push('append');
      }),
    };
    svc.admitModelCall = vi.fn(async () => {
      order.push('admit');
    });
    const metered = meterJournal(inner, svc);
    await metered.append(modelRequestRecord());
    expect(order).toEqual(['admit', 'append']);
    expect(svc.admitModelCall).toHaveBeenCalledWith({
      callId: 'call-1',
      providerId: 'anthropic',
      modelId: 'claude',
    });
  });

  it('never dispatches when admission is rejected', async () => {
    const svc = services();
    svc.admitModelCall = vi.fn(async () => {
      throw new Error('model-call limit reached');
    });
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    await expect(metered.append(modelRequestRecord())).rejects.toThrow('model-call limit reached');
    expect(inner.append).not.toHaveBeenCalled();
  });

  it('records completed usage, with provenance and tokens, after a model-response', async () => {
    const svc = services();
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({ promptTokens: 10, completionTokens: 5, totalTokens: 15 }),
    });
    await metered.append(chargeRecord());
    expect(inner.append).toHaveBeenCalledTimes(2);
    expect(svc.recorded).toEqual([
      {
        callId: 'call-1',
        outcome: 'completed',
        provenance: 'reported',
        tokens: { input: 10, output: 5 },
        final: true,
      },
    ]);
  });

  it("waits for the call's charge record before reporting it, then reports the charge it states", async () => {
    const svc = services();
    const metered = meterJournal({ append: vi.fn(async () => {}) }, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({ promptTokens: 10, completionTokens: 5, totalTokens: 15 }),
    });
    expect(svc.recorded).toEqual([]);
    await metered.append(chargeRecord({ status: 'billed', amountMicroUsd: 1234 }));
    expect(svc.recorded).toEqual([
      {
        callId: 'call-1',
        outcome: 'completed',
        provenance: 'reported',
        tokens: { input: 10, output: 5 },
        charge: { currency: 'USD', micros: '1234' },
        final: true,
      },
    ]);
  });

  it('reports an estimated cost as a charge and an unknown one as none', async () => {
    for (const [cost, charge] of [
      [
        { status: 'estimated', amountMicroUsd: 7 },
        { currency: 'USD', micros: '7' },
      ],
      [{ status: 'unknown', reason: 'no-rate' }, undefined],
    ] as const) {
      const svc = services();
      const metered = meterJournal({ append: vi.fn(async () => {}) }, svc);
      await metered.append({
        ...modelIdentity(),
        kind: 'model-response',
        response: committed({ promptTokens: 10, completionTokens: 5, totalTokens: 15 }),
      });
      await metered.append(chargeRecord(cost));
      expect(svc.recorded[0]?.charge).toEqual(charge);
      if (charge === undefined) expect(svc.recorded[0]).not.toHaveProperty('charge');
    }
  });

  it('records the prompt-cache read and write a model-response reports', async () => {
    const svc = services();
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({
        promptTokens: 100,
        completionTokens: 5,
        totalTokens: 105,
        cacheReadTokens: 60,
        cacheWriteTokens: 30,
      }),
    });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({
      provenance: 'reported',
      tokens: { input: 100, output: 5, cacheRead: 60, cacheWrite: 30 },
    });
  });

  it('records unknown usage, with no token fields, on a model-failure', async () => {
    const svc = services();
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-failure',
      error: { name: 'Error', message: 'timeout' },
    });
    expect(svc.recorded).toEqual([
      { callId: 'call-1', outcome: 'failed', provenance: 'unknown', final: true },
    ]);
    expect(svc.recorded[0]).not.toHaveProperty('tokens');
  });

  // A reply that only decorates itself with token counts, without the committed marker core
  // writes, carries no usage: reading as more trustworthy than 'unknown' should mean.
  it('omits tokens for unknown provenance even when metadata carries plain token counts', async () => {
    const svc = services();
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: response({ metadata: { inputTokens: 10, outputTokens: 5 } }),
    });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({
      callId: 'call-1',
      outcome: 'completed',
      provenance: 'unknown',
    });
    expect(svc.recorded[0]).not.toHaveProperty('tokens');
  });

  it('records a complete commit with cache write tokens as reported, tokens and all', async () => {
    const svc = services();
    const metered = meterJournal({ append: vi.fn(async () => {}) }, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({
        promptTokens: 1000,
        completionTokens: 20,
        totalTokens: 1020,
        cacheReadTokens: 800,
        cacheWriteTokens: 150,
      }),
    });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({
      provenance: 'reported',
      tokens: { input: 1000, output: 20, cacheRead: 800, cacheWrite: 150 },
    });
  });

  it('records a partial commit as partial with the counts it carries', async () => {
    const svc = services();
    const metered = meterJournal({ append: vi.fn(async () => {}) }, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({ promptTokens: 10, completionTokens: 5, incomplete: true }),
    });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({
      provenance: 'partial',
      tokens: { input: 10, output: 5 },
    });
  });

  it('records a response with no committed usage as unknown with no tokens', async () => {
    const svc = services();
    const metered = meterJournal({ append: vi.fn(async () => {}) }, svc);
    await metered.append({ ...modelIdentity(), kind: 'model-response', response: response() });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({ provenance: 'unknown' });
    expect(svc.recorded[0]).not.toHaveProperty('tokens');
  });

  // A fractional count is not a token count, so it is never committed: nothing reaches the ledger.
  it('treats fractional token counts as no usage', async () => {
    const svc = services();
    const metered = meterJournal({ append: vi.fn(async () => {}) }, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({ promptTokens: 10.4, completionTokens: 5.6 }),
    });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({ provenance: 'unknown' });
    expect(svc.recorded[0]).not.toHaveProperty('tokens');
  });

  // A count the ledger cannot hold is not a count: core commits no usage for a call missing one.
  it('treats a negative token count as no usage instead of propagating it', async () => {
    const svc = services();
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-response',
      response: committed({ promptTokens: 10, completionTokens: -3 }),
    });
    await metered.append(chargeRecord());
    expect(svc.recorded[0]).toMatchObject({ provenance: 'unknown' });
    expect(svc.recorded[0]).not.toHaveProperty('tokens');
  });

  it('carries the cache write a provider states through the port to the ledger', async () => {
    const scripted = createScriptedProvider([
      {
        text: 'ok',
        usage: { inputTokens: 1000, outputTokens: 20, cacheReadTokens: 800, cacheWriteTokens: 150 },
      },
    ]);
    const agent = new ConversationAgent({
      name: 'metered',
      aiProviders: [scripted.provider],
      defaultModel: { provider: scripted.provider.name, model: 'test-model' },
    });
    const svc = services();
    await agent.run('hi', {
      signal: new AbortController().signal,
      executionJournal: meterJournal({ append: async () => {} }, svc),
    });
    expect(svc.recorded).toHaveLength(1);
    expect(svc.recorded[0]).toMatchObject({
      outcome: 'completed',
      provenance: 'reported',
      tokens: { input: 1000, output: 20, cacheRead: 800, cacheWrite: 150 },
    });
  });

  // Cache-hit admission-free: a cache hit costs nothing to serve, so the ledger accepts it
  // reported straight through, with no prior admission, as long as it carries its own identity —
  // this adapter must send that identity rather than spending a call-limit allowance for free.
  it('reports a cache hit without admission, appending before recording, carrying its own identity', async () => {
    const svc = services();
    const order: string[] = [];
    const inner: IExecutionJournal = {
      append: vi.fn(async () => {
        order.push('append');
      }),
    };
    const baseRecordUsage = svc.recordUsage.bind(svc);
    svc.recordUsage = vi.fn(async (report) => {
      order.push('record');
      await baseRecordUsage(report);
    });
    const metered = meterJournal(inner, svc);
    await metered.append({
      ...modelIdentity(),
      kind: 'model-cache-hit',
      response: response(),
    });
    expect(svc.admitModelCall).not.toHaveBeenCalled();
    expect(order).toEqual(['append', 'record']);
    expect(svc.recorded[0]).toMatchObject({
      callId: 'call-1',
      outcome: 'cache-hit',
      providerId: 'anthropic',
      modelId: 'claude',
    });
  });

  it('passes through record kinds it does not meter', async () => {
    const svc = services();
    const inner: IExecutionJournal = { append: vi.fn(async () => {}) };
    const metered = meterJournal(inner, svc);
    const toolIntent: TExecutionJournalRecord = {
      recordId: 'r2',
      executionId: 'exec-1',
      kind: 'tool-intent',
      actionId: 'a1',
      parentCallId: 'call-1',
      toolCallId: 'tc1',
      toolName: 'act',
      parameters: {},
    };
    await metered.append(toolIntent);
    expect(inner.append).toHaveBeenCalledWith(toolIntent);
    expect(svc.admitModelCall).not.toHaveBeenCalled();
    expect(svc.recordUsage).not.toHaveBeenCalled();
  });
});

describe('meterRecoverableJournal', () => {
  it('preserves read() while metering append()', async () => {
    const svc = services();
    const stored: TExecutionJournalRecord[] = [];
    const inner: IRecoverableExecutionJournal = {
      append: vi.fn(async (record: TExecutionJournalRecord) => {
        stored.push(record);
      }),
      read: vi.fn(async (executionId: string) =>
        stored.filter((record) => record.executionId === executionId),
      ),
    };
    const metered = meterRecoverableJournal(inner, svc);
    await metered.append(modelRequestRecord());
    await expect(metered.read('exec-1')).resolves.toEqual([modelRequestRecord()]);
    expect(svc.admitted).toHaveLength(1);
  });
});
