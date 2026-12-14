import { describe, expect, it } from 'vitest';
import { ConversationAgent } from '@robota-sdk/agent-core';
import { createScriptedProvider, type TScriptedTurn } from '@robota-sdk/agent-core/testing';
import {
  createRoundtable,
  type Money,
  type PricePolicy,
  type UsageRecord,
} from '@robota-sdk/agent-roundtable';
import { runtimeParticipant } from './runtime-participant';
import { settledCallPricing } from './settled-pricing';

const usd = (micros: string): Money => ({ currency: 'USD', micros });
/** What a call may cost before it is made: the root's own opinion, apart from any charge. */
const bound = () => usd('600');

/** One scripted answer that states the charge the provider billed for it, or none. */
const answer = (amountMicroUsd?: number): TScriptedTurn => ({
  text: 'ok',
  usage: {
    inputTokens: 5,
    outputTokens: 2,
    ...(amountMicroUsd !== undefined && { cost: { status: 'billed', amountMicroUsd } }),
  },
});

function room(pricing: PricePolicy, turns: readonly TScriptedTurn[]) {
  const scripted = createScriptedProvider(turns);
  const participant = runtimeParticipant({
    id: 'worker',
    runtime: { id: 'fixture/agent', version: '1' },
    enforcement: { providerAttempts: 1, requestOverheadTokens: 64 },
    createAgent: async () =>
      new ConversationAgent({
        name: 'worker',
        aiProviders: [scripted.provider],
        defaultModel: { provider: scripted.provider.name, model: 'test-model', maxTokens: 64 },
      }),
  });
  const conversation = createRoundtable({
    conversationId: 'settled',
    participants: [participant],
    limits: { maxTurnsPerRun: turns.length },
    budget: { cost: usd('1000') },
    pricing,
  });
  return { conversation, scripted };
}

const settledOf = (record: UsageRecord) => (record.status === 'settled' ? record : undefined);

describe('settledCallPricing', () => {
  it('stores the charge a call attests as its cost, and none as an unpriced call', () => {
    const policy = settledCallPricing({ version: 'v1', bound });
    expect(policy.version).toBe('v1');
    expect(policy.bound).toBe(bound);
    const base = { status: 'settled' } as UsageRecord;
    expect(policy.cost({ ...base, charge: usd('9') } as UsageRecord)).toEqual(usd('9'));
    expect(policy.cost(base)).toBeNull();
    expect(settledCallPricing({ version: 'v1' }).bound).toBeUndefined();
  });

  it('refuses the call that would exceed the cap, before it reaches the provider', async () => {
    const { conversation, scripted } = room(settledCallPricing({ version: 'v1', bound }), [
      answer(700),
      answer(1),
    ]);
    const result = await conversation.run();
    expect(result).toMatchObject({ status: 'limited', reason: 'budget' });
    expect(scripted.requests).toHaveLength(1);
    const [record] = conversation.snapshot().usage;
    expect(settledOf(record!)).toMatchObject({
      charge: usd('700'),
      price: { version: 'v1', cost: usd('700') },
    });
    await conversation.dispose();
  });

  it('admits the next call when the charge it attests leaves room for its bound', async () => {
    const { conversation, scripted } = room(settledCallPricing({ version: 'v1', bound }), [
      answer(100),
      answer(100),
    ]);
    await conversation.run();
    expect(scripted.requests).toHaveLength(2);
    expect(conversation.snapshot().usage.map((r) => settledOf(r)?.price?.cost)).toEqual([
      usd('100'),
      usd('100'),
    ]);
    await conversation.dispose();
  });

  it('leaves a host policy that ignores the charge to store its own cost', async () => {
    const own: PricePolicy = {
      version: 'own',
      cost: () => usd('50'),
      bound,
    };
    const { conversation, scripted } = room(own, [answer(700), answer(700)]);
    await conversation.run();
    expect(scripted.requests).toHaveLength(2);
    const records = conversation.snapshot().usage.map(settledOf);
    expect(records.map((r) => r?.charge)).toEqual([usd('700'), usd('700')]);
    expect(records.map((r) => r?.price?.cost)).toEqual([usd('50'), usd('50')]);
    await conversation.dispose();
  });

  it('keeps the bound of a call whose cost the provider left unknown', async () => {
    const { conversation, scripted } = room(settledCallPricing({ version: 'v1', bound }), [
      answer(),
      answer(),
    ]);
    const result = await conversation.run();
    expect(result).toMatchObject({ status: 'limited', reason: 'budget' });
    expect(scripted.requests).toHaveLength(1);
    const [record] = conversation.snapshot().usage;
    expect(record).not.toHaveProperty('charge');
    expect(settledOf(record!)?.price).toEqual({ version: 'v1', cost: null });
    await conversation.dispose();
  });
});
