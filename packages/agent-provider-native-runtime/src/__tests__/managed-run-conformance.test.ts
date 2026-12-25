/**
 * The managed-run conformance cases against this adapter's scripted native runtime.
 *
 * The released cases drive their own scripted double, so they cannot be pointed at another
 * provider. Each obligation they name is checked here against the adapter itself: the real host
 * turn of `agent-core/testing` runs the adapter's own preparation and turn, and the native side is
 * the scripted runtime. A case added to the released list needs an entry here to compile.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { advanceManagedBinding } from '@robota-sdk/agent-core';
import {
  MANAGED_PROVIDER_CONFORMANCE,
  createManagedRunHarness,
} from '@robota-sdk/agent-core/testing';
import type { TManagedViolation } from '@robota-sdk/agent-core/testing';
import type {
  IManagedTurnHost,
  TManagedPreparation,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

import { NativeRuntimeProvider } from '../native-runtime-provider.js';
import {
  fakeHost,
  fakeNativeRuntime,
  REJECTION_MESSAGE_ID,
  rejectedTurn,
  turnInput,
  type IFakeScript,
} from './fake-native-runtime.js';

let scratchRoot: string;
let created: NativeRuntimeProvider[] = [];

beforeEach(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'native-conformance-test-'));
});

afterEach(async () => {
  vi.useRealTimers();
  for (const native of created) await native.close();
  created = [];
  rmSync(scratchRoot, { recursive: true, force: true });
});

const call = (id: string, value: number) => ({
  id,
  name: 'mcp__host__act',
  input: { value },
});

/**
 * The real host turn over the adapter: the harness asks the adapter to prepare the turn it was
 * given and runs what the adapter answered. `quiet` drops the adapter's reports of activity;
 * `reported` answers when the host has taken the last event it was sent.
 */
function hosted(script: IFakeScript, options: { timeout?: number; quiet?: boolean } = {}) {
  const fake = fakeNativeRuntime(script);
  const native = new NativeRuntimeProvider(
    {
      name: 'native-runtime',
      credential: 'synthetic-credential',
      nativeRoot: '/fake/root',
      scratchRoot,
      maxLiveConnections: 4,
    },
    fake.dependencies,
  );
  created.push(native);
  let lastEvent = Promise.resolve();
  const preparing = async (
    ...[input, signal]: Parameters<NativeRuntimeProvider['prepare']>
  ): Promise<TManagedPreparation> => {
    const prepared = await native.prepare(input, signal);
    if (prepared.kind !== 'ready') return prepared;
    const watched = (host: IManagedTurnHost): IManagedTurnHost => ({
      ...host,
      emit: (event) => {
        if (event.kind === 'activity' && options.quiet === true) return Promise.resolve();
        lastEvent = host.emit(event);
        return lastEvent;
      },
    });
    return { kind: 'ready', turn: { run: (host) => prepared.turn.run(watched(host)) } };
  };
  const harness = createManagedRunHarness([], {
    continuation: 'live',
    isolatesHelperRequests: native.isolatesHelperRequests,
    stopWithinMs: native.stopWithinMs,
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    preparing,
  });
  return { ...harness, fake, native, reported: () => lastEvent };
}

const usage = (message: TUniversalMessage) =>
  (message.metadata as { usage?: Record<string, number> } | undefined)?.usage;

/** A frame's usage precedes its submission and is committed on that frame, cache portions included. */
async function reportsUsageBeforeSubmission(): Promise<void> {
  const f = hosted({
    frames: [[call('toolu_1', 1)], [call('toolu_2', 2)]],
    final: 'Done.',
    finalUsage: {
      start: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 7 },
      delta: { output_tokens: 6 },
    },
  });
  expect((await f.execute()).success).toBe(true);
  const assistants = f.history().filter((message) => message.role === 'assistant');
  // The host gives a tool frame its own identity in its record; the final reply keeps the native one.
  expect(assistants.at(-1)?.id).toBe('msg_3');
  expect(assistants.map(usage)).toMatchObject([
    { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    { inputTokens: 12, outputTokens: 6, totalTokens: 18, cacheReadTokens: 7 },
  ]);
}

/** One complete frame at a time: its calls run before the next frame is submitted. */
async function submitsOneFrameAtATime(): Promise<void> {
  const f = hosted({
    frames: [[call('toolu_1', 1), call('toolu_2', 2)], [call('toolu_3', 3)]],
    final: 'Done.',
  });
  expect((await f.execute()).success).toBe(true);
  expect(f.toolEffects).toEqual([1, 2, 3]);
  expect(f.history().map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'tool',
    'tool',
    'assistant',
    'tool',
    'assistant',
  ]);
}

/**
 * Identities an earlier turn of the connection used are refused by the adapter itself: the host
 * checks them against its own record, the adapter against what its process already sent.
 */
async function refusesReusedIdentities(): Promise<void> {
  const second = fakeHost();
  const fake = fakeNativeRuntime({
    frames: [],
    final: 'First.',
    later: [
      {
        frames: [],
        final: '',
        stop: {
          // The second turn names the model message the first one already used.
          stall: [
            {
              type: 'stream_event',
              parent_tool_use_id: null,
              event: {
                type: 'message_start',
                message: { id: 'msg_1', usage: { input_tokens: 1, output_tokens: 1 } },
              },
            },
          ],
          reached: second.abort,
          onInterrupt: [],
        },
      },
    ],
  });
  const native = new NativeRuntimeProvider(
    {
      name: 'native-runtime',
      credential: 'synthetic-credential',
      nativeRoot: '/fake/root',
      scratchRoot,
      maxLiveConnections: 4,
    },
    fake.dependencies,
  );
  created.push(native);
  const first = turnInput();
  const prepared = await native.prepare(first, new AbortController().signal);
  if (prepared.kind !== 'ready') throw new Error('expected a ready preparation');
  await prepared.turn.run(fakeHost().host);
  const text = (role: 'user' | 'assistant', content: string, id: string): TUniversalMessage => ({
    id,
    role,
    content,
    timestamp: new Date(),
    state: 'complete',
  });
  const next = await native.prepare(
    {
      ...first,
      history: [
        ...first.history,
        text('user', first.prompt, 'u1'),
        text('assistant', 'First.', 'msg_1'),
      ],
      prompt: 'Again',
      binding: advanceManagedBinding(first.binding, { frameIds: [], actionIds: [] })!,
    },
    second.host.signal,
  );
  if (next.kind !== 'ready') throw new Error('expected a ready preparation');
  await expect(next.turn.run(second.host)).rejects.toThrow('has no unique identity');
}

/** A rejection is attested only before any frame was submitted. */
async function rejectsOnlyBeforeAnyFrame(): Promise<void> {
  for (const status of [400, 403, 422] as const) {
    const f = hosted(rejectedTurn({ status }));
    const result = await f.execute();
    const message = `The model service rejected the request (HTTP ${status}).`;
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain(message);
    expect(f.settlements).toEqual([
      {
        executionId: f.executionId(),
        outcome: 'rejected',
        messageId: REJECTION_MESSAGE_ID,
        frameIds: [],
        actionIds: [],
      },
    ]);
    expect(f.history().at(-1)).toMatchObject({
      role: 'assistant',
      id: REJECTION_MESSAGE_ID,
      content: message,
      metadata: { providerError: true },
    });
  }
  // The same rejection after a tool frame is no rejection: the adapter does not attest it.
  const late = hosted(rejectedTurn({ frames: [[call('toolu_1', 1)]] }));
  const result = await late.execute();
  expect(result.success).toBe(false);
  expect(late.settlements).toEqual([]);
  expect(late.history().some((message) => message.id === REJECTION_MESSAGE_ID)).toBe(false);
}

/** A cancelled turn keeps its cut-off reply under the native message's own, fresh identity. */
async function keepsCutOffReplyUnderFreshIdentity(): Promise<void> {
  const stream = (event: object) => ({ type: 'stream_event', parent_tool_use_id: null, event });
  const f = hosted({
    frames: [],
    final: '',
    stop: {
      stall: [
        stream({
          type: 'message_start',
          message: { id: 'msg_cut', usage: { input_tokens: 1, output_tokens: 1 } },
        }),
        stream({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        }),
        stream({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'half an answ' },
        }),
      ],
      reached: () => f.abort.abort(),
      onInterrupt: [
        {
          type: 'assistant',
          parent_tool_use_id: null,
          aborted: true,
          message: { id: 'msg_cut', content: [{ type: 'text', text: 'half an answ' }] },
        },
        stream({ type: 'message_stop' }),
        {
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [{ type: 'text', text: '[Request interrupted by user]' }],
          },
        },
        {
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          terminal_reason: 'aborted_streaming',
        },
      ],
    },
  });
  const result = await f.execute();
  expect(result).toMatchObject({ success: true, interrupted: true });
  expect(f.history().at(-1)).toMatchObject({
    id: 'msg_cut',
    role: 'assistant',
    content: 'half an answ',
    state: 'interrupted',
  });
  expect(f.settlements).toMatchObject([{ outcome: 'interrupted', messageId: 'msg_cut' }]);
}

/** One adapter check for each obligation the released cases name; a new case fails to compile here. */
const ADAPTER_CASES: Record<TManagedViolation, () => Promise<void>> = {
  'usage-after-submission': reportsUsageBeforeSubmission,
  'changed-repeat-usage': reportsUsageBeforeSubmission,
  'overlapping-frames': submitsOneFrameAtATime,
  'reused-frame-identity': refusesReusedIdentities,
  'rejection-after-frame': rejectsOnlyBeforeAnyFrame,
  'reused-message-identity': keepsCutOffReplyUnderFreshIdentity,
};

describe('the managed-run conformance cases against the native runtime adapter', () => {
  it.each(MANAGED_PROVIDER_CONFORMANCE.map(({ name, violation }) => [name, violation] as const))(
    '%s',
    async (_name, violation) => {
      await ADAPTER_CASES[violation]();
    },
  );

  it('keeps a long reply from ending at the host idle bound by reporting activity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const IDLE_MS = 120;
    // Every wait for a part of the reply is shorter than the idle bound; two of them are longer.
    const longReply = (quiet: boolean) => {
      const turn = hosted(
        {
          frames: [],
          final: 'A long reply.',
          finalChunks: {
            count: 3,
            release: async () => {
              await turn.reported();
              vi.advanceTimersByTime(IDLE_MS - 1);
            },
          },
        },
        { timeout: IDLE_MS, quiet },
      );
      return turn.execute();
    };
    expect(await longReply(false)).toMatchObject({ success: true });
    const result = await longReply(true);
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('idle timeout');
  });
});
