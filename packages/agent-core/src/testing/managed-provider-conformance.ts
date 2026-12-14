/**
 * Managed-run provider conformance cases (test-only).
 *
 * Each case drives a scripted managed provider through the real host and asserts what the host
 * guarantees a provider that keeps one obligation. `violation` names the option that makes the
 * double break exactly that obligation, so a case that cannot fail is caught.
 */

import assert from 'node:assert/strict';

import { estimateContextTokensFromMessages } from '../context/estimation.js';
import { readTokenUsageFromMessage } from '../context/token-usage.js';
import { sumMessagesUsage } from '../services/execution-usage.js';
import { createManagedRunHarness } from './managed-run-harness.js';
import { managedToolFrame } from './scripted-managed-provider.js';
import type { TManagedStep, TManagedViolation } from './scripted-managed-provider.js';

export interface IManagedConformanceCase {
  name: string;
  violation: TManagedViolation;
  /** Rejects when the provider breaks the obligation; `violation` makes the double break it. */
  run(violation?: TManagedViolation): Promise<void>;
}

/** Every field of `expected` equals the same field of `actual`, recursively. */
function assertMatch(actual: unknown, expected: unknown, path = 'value'): void {
  if (typeof expected !== 'object' || expected === null)
    return assert.equal(actual, expected, path);
  assert.ok(typeof actual === 'object' && actual !== null, path);
  for (const [key, value] of Object.entries(expected))
    assertMatch((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
}

const triple = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };
const usageOf = (id: string, usage: object) => ({ kind: 'usage', frameId: id, usage }) as never;

async function commitsRequestUsage(violation?: TManagedViolation): Promise<void> {
  const caches = [{ cacheReadTokens: 3, cacheWriteTokens: 0 }, {}, { cacheReadTokens: 5 }];
  const steps: TManagedStep[] = caches.flatMap((cache, index): TManagedStep[] => {
    const id = `frame-${index + 1}`;
    const event = usageOf(id, { ...triple, ...cache });
    return [
      { emit: event },
      { emit: event },
      { execute: managedToolFrame(id, [[`call-${index + 1}`, index + 1]]) },
    ];
  });
  steps.push({
    emit: usageOf('final-frame', { promptTokens: 5, completionTokens: 1, totalTokens: 6 }),
  });
  const f = createManagedRunHarness(steps, { violation });
  assert.equal((await f.execute()).success, true);
  const turn = f.history();
  const assistants = turn.filter((message) => message.role === 'assistant');
  assert.deepEqual(
    assistants.map((message) => readTokenUsageFromMessage(message)),
    [
      { inputTokens: 8, outputTokens: 2, totalTokens: 10, cacheReadTokens: 3, cacheWriteTokens: 0 },
      { inputTokens: 8, outputTokens: 2, totalTokens: 10 },
      { inputTokens: 8, outputTokens: 2, totalTokens: 10, cacheReadTokens: 5 },
      { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
    ],
  );
  assert.deepEqual(
    assistants.map((message) => message.metadata?.usageProvenance),
    ['complete', 'complete', 'complete', 'complete'],
  );
  assert.deepEqual(sumMessagesUsage(turn), {
    promptTokens: 29,
    completionTokens: 7,
    totalTokens: 36,
    cacheReadTokens: 8,
    cacheWriteTokens: 0,
  });
  // The context is the size of the last request, not the turn's spend.
  assertMatch(estimateContextTokensFromMessages(turn), { providerTokens: 6, usedTokens: 6 });
}

async function submitsOneFrameAtATime(violation?: TManagedViolation): Promise<void> {
  const f = createManagedRunHarness(
    [
      {
        execute: managedToolFrame('frame-1', [
          ['call-1', 1],
          ['call-2', 2],
        ]),
      },
      { execute: managedToolFrame('frame-2', [['call-3', 3]]) },
    ],
    { violation },
  );
  assert.equal((await f.execute()).success, true);
  assert.deepEqual(f.toolEffects, [1, 2, 3]);
  assert.deepEqual(
    f.history().map((message) => message.role),
    ['user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'assistant'],
  );
}

/** A committed earlier turn: one tool frame and its result, whose identities a later turn may not reuse. */
function earlierTurn() {
  return [
    managedToolFrame('earlier-frame', [['earlier-call', 1]]),
    {
      id: 'earlier-result',
      role: 'tool' as const,
      content: 'effect:1',
      toolCallId: 'earlier-call',
      timestamp: new Date(0),
      state: 'complete' as const,
      metadata: { toolName: 'act' },
    },
  ];
}

async function submitsFreshFrameIdentities(violation?: TManagedViolation): Promise<void> {
  const earlier = earlierTurn();
  const steps = [{ execute: managedToolFrame('new-frame', [['new-call', 2]]) }];
  const f = createManagedRunHarness(steps, { violation, earlier });
  assert.equal((await f.execute()).success, true);
  assert.deepEqual(f.toolEffects, [2]);
}

async function rejectsOnlyBeforeAnyFrame(violation?: TManagedViolation): Promise<void> {
  for (const status of [400, 403, 422] as const) {
    const messageId = 'native-rejection';
    const f = createManagedRunHarness(
      [{ end: { kind: 'rejected', messageId, failure: { status } } }],
      { violation, continuation: 'live-process' },
    );
    const result = await f.execute();
    const message = `The model service rejected the request (HTTP ${status}).`;
    assert.equal(result.success, false);
    assert.ok(result.error?.message.includes(message), 'the typed failure states the rejection');
    assert.deepEqual(f.settlements, [
      { executionId: f.executionId(), outcome: 'rejected', messageId, frameIds: [], actionIds: [] },
    ]);
    assertMatch(f.history().at(-1), {
      role: 'assistant',
      id: messageId,
      content: message,
      metadata: { providerError: true },
    });
    assert.deepEqual(f.records, [
      {
        kind: 'managed-failure',
        recordId: `${f.executionId()}:managed-failure`,
        callId: `${f.executionId()}:managed-failure`,
        executionId: f.executionId(),
        providerId: 'scripted-managed-provider',
        modelId: 'managed-model',
        messageId,
      },
    ]);
  }
}

async function keepsCutOffReplyUnderFreshIdentity(violation?: TManagedViolation): Promise<void> {
  const f = createManagedRunHarness(
    [() => f.abort.abort(), { interrupt: { id: 'partial-1', content: 'half an answ' } }],
    { violation, earlier: earlierTurn() },
  );
  const result = await f.execute();
  assertMatch(result, { success: true, interrupted: true });
  const last = f.history().at(-1);
  assertMatch(last, {
    id: 'partial-1',
    role: 'assistant',
    content: 'half an answ',
    state: 'interrupted',
    metadata: {
      executionId: f.executionId(),
      providerId: 'scripted-managed-provider',
      modelId: 'managed-model',
    },
  });
  assert.ok(!(last?.metadata && 'usage' in last.metadata));
  assert.equal(f.settlements.length, 1);
  assertMatch(f.settlements[0], { outcome: 'interrupted', messageId: 'partial-1' });
  const appended = f.events.filter(
    (event) =>
      event.name === 'history_mutation' &&
      (event.data as { message: { id: string } }).message.id === 'partial-1',
  );
  assert.equal(appended.length, 1);
}

export const MANAGED_PROVIDER_CONFORMANCE: readonly IManagedConformanceCase[] = [
  {
    name: 'reports a frame usage before submitting the frame, and commits it on that frame',
    violation: 'usage-after-submission',
    run: commitsRequestUsage,
  },
  {
    name: 'repeats a usage report unchanged',
    violation: 'changed-repeat-usage',
    run: commitsRequestUsage,
  },
  {
    name: 'submits one complete frame at a time and waits for its receipts',
    violation: 'overlapping-frames',
    run: submitsOneFrameAtATime,
  },
  {
    name: 'submits frames whose identities no earlier turn used',
    violation: 'reused-frame-identity',
    run: submitsFreshFrameIdentities,
  },
  {
    name: 'ends a turn as rejected only before any frame was submitted',
    violation: 'rejection-after-frame',
    run: rejectsOnlyBeforeAnyFrame,
  },
  {
    name: 'ends a cancelled turn with a cut-off reply under a fresh message identity',
    violation: 'reused-message-identity',
    run: keepsCutOffReplyUnderFreshIdentity,
  },
];
