import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  advanceManagedBinding,
  ConfigurationError,
  ManagedTurnRefusedError,
  ProviderError,
} from '@robota-sdk/agent-core';
import { runProcessEndNow } from '@robota-sdk/agent-core/node';
import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedTurnOutcome,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

import { PINNED_NATIVE_RUNTIME } from '../native-executable.js';
import { NativeRuntimeProvider } from '../native-runtime-provider.js';
import {
  ACT_TOOL,
  fakeHost,
  fakeNativeRuntime,
  pause,
  REJECTION_MESSAGE_ID,
  rejectedTurn,
  standInExecutable,
  turnInput,
  type IFakeScript,
} from './fake-native-runtime.js';

let scratchRoot: string;
let created: NativeRuntimeProvider[] = [];

beforeEach(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'native-provider-test-'));
});

afterEach(async () => {
  vi.useRealTimers();
  for (const native of created) await native.close();
  created = [];
  rmSync(scratchRoot, { recursive: true, force: true });
});

function provider(script: IFakeScript, interruptGraceMs?: number, lateInterruptGraceMs = 0) {
  const fake = fakeNativeRuntime(script);
  const native = new NativeRuntimeProvider(
    {
      name: 'native-runtime',
      credential: 'synthetic-credential',
      nativeRoot: '/fake/root',
      scratchRoot,
      maxLiveConnections: 4,
    },
    interruptGraceMs === undefined
      ? fake.dependencies
      : { ...fake.dependencies, interruptGraceMs, lateInterruptGraceMs },
  );
  created.push(native);
  return { fake, provider: native };
}

const text = (role: 'user' | 'assistant', content: string, id: string): TUniversalMessage => ({
  id,
  role,
  content,
  timestamp: new Date(),
  state: 'complete',
});

/**
 * One managed turn as the host runs it: prepared first, then run on what the preparation answered.
 * A refused preparation is thrown as the host throws it.
 */
async function run(
  native: IManagedRunProvider,
  input: IManagedTurnInput,
  host: IManagedTurnHost,
): Promise<TManagedTurnOutcome> {
  const prepared = await native.prepare(input, host.signal);
  if (prepared.kind !== 'ready') throw new ManagedTurnRefusedError(native.name, prepared.reason);
  return prepared.turn.run(host);
}

/** The host ends one connection. */
function release(native: IManagedRunProvider, connectionId: string): void {
  if (native.continuation.mode === 'fresh') throw new Error('expected a provider that continues');
  native.continuation.release(connectionId);
}

/** The reply a completed turn attested. */
const completed = (content: string, id?: string) => ({
  kind: 'completed' as const,
  reply: { content, ...(id === undefined ? {} : { id }) },
});

/** The input of the turn after `previous`: its history plus its prompt and an answer, and a new prompt. */
function continuing(
  previous: IManagedTurnInput,
  turn: { frameIds: string[]; actionFrontier: string[]; content: string },
  overrides: Partial<IManagedTurnInput> = {},
): IManagedTurnInput {
  const revision = previous.binding.revision + 1;
  return {
    ...previous,
    history: [
      ...previous.history,
      text('user', previous.prompt, `u${revision - 1}`),
      text('assistant', `answer ${revision}`, `a${revision}`),
    ],
    prompt: turn.content,
    binding: {
      ...previous.binding,
      revision,
      frameIds: turn.frameIds,
      actionFrontier: turn.actionFrontier,
    },
    ...overrides,
  };
}

/** Resolves once the native process of the first launch was told to terminate. */
const terminated = (fake: { launches: { terminate: AbortSignal }[] }): Promise<void> => {
  const { terminate } = fake.launches[0]!;
  return new Promise((resolve) => {
    if (terminate.aborted) resolve();
    else terminate.addEventListener('abort', () => resolve(), { once: true });
  });
};

const call = (id: string, value: number, extra: object = {}) => ({
  id,
  name: 'mcp__host__act',
  input: { value },
  ...extra,
});

/** A committed tool result as the host stores it for a tool that declares provenance. */
const attributedToolResult = (toolCallId: string): TUniversalMessage => ({
  id: `t-${toolCallId}`,
  role: 'tool',
  toolCallId,
  content: '1',
  parts: [
    { type: 'text', text: 'Source: host act' },
    { type: 'text', text: '1' },
  ],
  timestamp: new Date(),
  state: 'complete',
});

const withParts = (message: TUniversalMessage): TUniversalMessage => ({
  ...message,
  parts: [{ type: 'text', text: 'x' }],
});

// The adapter runs only where it can confine the native process, which is macOS alone. Windows
// cannot open a directory to flush it, so a restart position is never proved there; the platform is
// refused at selection, so these cases exercise code no Windows host can reach.
const NO_DURABLE_DIRECTORY = process.platform === 'win32';

describe('a positively identified native API rejection', () => {
  const failureId = REJECTION_MESSAGE_ID;
  const failedTurn = rejectedTurn;

  it.each([400, 403, 422] as const)(
    'accepts only the host error for %i and continues on the same native query',
    async (status) => {
      const { provider: native, fake } = provider({
        ...failedTurn({ status }),
        later: [{ frames: [], final: 'Follow-up answer' }],
        betweenTurns: (index, _options, identity) => {
          if (index !== 0) return undefined;
          return {
            type: 'command_lifecycle',
            state: 'cancelled',
            uuid: '00000000-0000-4000-8000-000000000006',
            command_uuid: identity.promptId,
            session_id: identity.sessionId,
          };
        },
      });
      const { host, batches } = fakeHost();
      const first = turnInput();
      // The native error is attested as data, with the status and nothing of the vendor's text.
      await expect(run(native, first, host)).resolves.toEqual({
        kind: 'rejected',
        messageId: failureId,
        failure: { status },
      });
      // The provider took the late acknowledgement of the rejected prompt.
      await fake.idle[0];
      await expect(
        run(
          native,
          continuing(first, { frameIds: [], actionFrontier: [], content: 'Follow up' }),
          host,
        ),
      ).resolves.toMatchObject(completed('Follow-up answer'));
      expect(batches).toEqual([]);
      expect(fake.queries).toHaveLength(1);
    },
  );

  it.each([
    { name: 'different prompt', result: { user_message_uuid: 'other' } },
    { name: 'result index gap', result: { result_index: 2 } },
    { name: 'different runtime session', result: { session_id: failureId } },
    { name: 'different assistant response', assistant: { api_error_status: 401 } },
    {
      name: 'a terminal status differing from the witnessed permission rejection',
      status: 403,
      result: { api_error_status: 400 },
    },
    {
      name: 'a permission response with the wrong assistant error',
      status: 403,
      assistant: { error: 'unknown' },
    },
    {
      name: 'an authentication rejection',
      assistant: { api_error_status: 401, error: 'authentication_failed' },
      result: { api_error_status: 401 },
    },
    {
      name: 'an unprocessable request with a mismatched terminal status',
      status: 422,
      result: { api_error_status: 400 },
    },
    {
      name: 'an unprocessable request with the wrong assistant error',
      status: 422,
      assistant: { error: 'authentication_failed' },
    },
    {
      name: 'a retry notification before an otherwise matching rejection',
      status: 422,
      beforeFailure: { subtype: 'api_retry' },
    },
    { name: 'unrecognized frame', beforeFailure: { type: 'unknown' } },
    { name: 'unrecognized status', beforeFailure: { status: 'unknown' } },
    { name: 'extra bookkeeping payload', beforeFailure: { request: {} } },
    {
      name: 'bookkeeping for a different prompt',
      beforeFailure: { user_message_uuids: [failureId] },
    },
    { name: 'actual tool work', frames: [[call('tool-before-error', 1)]] },
  ] as const)('refuses $name', async (options) => {
    const { provider: native, fake } = provider(failedTurn(options));
    const { host } = fakeHost();
    await expect(run(native, turnInput(), host)).rejects.toThrow();
    expect(fake.launches[0]?.terminate.aborted).toBe(true);
  });

  it.each([
    { name: 'matching completion', expectContinuation: true, override: {} },
    { name: 'unrelated command', expectContinuation: false, override: { command_uuid: failureId } },
    { name: 'unknown payload', expectContinuation: false, override: { request: {} } },
  ])(
    'handles a post-result $name before the next prompt',
    async ({ expectContinuation, override }) => {
      const { provider: native, fake } = provider({
        frames: [],
        final: 'Seed answer',
        later: [{ frames: [], final: 'Follow-up answer' }],
        betweenTurns: (index, _options, identity) => {
          if (index > 0) return undefined;
          return {
            type: 'command_lifecycle',
            state: 'completed',
            uuid: '00000000-0000-4000-8000-000000000004',
            command_uuid: identity.promptId,
            session_id: identity.sessionId,
            ...override,
          };
        },
      });
      const { host } = fakeHost();
      const first = turnInput();
      await expect(run(native, first, host)).resolves.toMatchObject(completed('Seed answer'));
      const follow = continuing(first, { frameIds: [], actionFrontier: [], content: 'Follow up' });
      if (expectContinuation) {
        await fake.idle[0];
        expect(fake.launches[0]?.terminate.aborted).toBe(false);
        await expect(run(native, follow, host)).resolves.toMatchObject(
          completed('Follow-up answer'),
        );
        expect(fake.queries).toHaveLength(1);
      } else {
        await terminated(fake);
        await expect(run(native, follow, host)).rejects.toThrow('refused: connection-ended');
      }
    },
  );
});

describe('NativeRuntimeProvider', () => {
  it('refuses a process that selected another credential source before host effects', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1)]],
      final: 'Unexpected.',
      apiKeySource: 'oauth',
    });
    const { host, batches } = fakeHost();
    await expect(run(native, turnInput(), host)).rejects.toThrow(
      'the native runtime chose a credential other than the one this provider bound',
    );
    expect(batches).toEqual([]);
    expect(fake.toolResults).toEqual([]);
  });

  it('admits a whole frame through the host and returns the native final answer', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2)]],
      final: 'Done.',
    });
    const { host, batches, events } = fakeHost();
    const result = await run(native, turnInput(), host);
    expect(result).toEqual({ kind: 'completed', reply: { id: 'msg_2', content: 'Done.' } });
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      id: 'msg_1',
      toolCalls: [
        { id: 'toolu_1', type: 'function', function: { name: 'act', arguments: '{"value":1}' } },
        { id: 'toolu_2', type: 'function', function: { name: 'act', arguments: '{"value":2}' } },
      ],
    });
    expect(fake.toolResults).toEqual([
      { id: 'toolu_1', isError: false, text: 'done:{"value":1}' },
      { id: 'toolu_2', isError: false, text: 'done:{"value":2}' },
    ]);
    expect(events.flatMap((event) => (event.kind === 'usage' ? [event.frameId] : []))).toEqual([
      'msg_1',
      'msg_2',
    ]);
    // The native process got no built-in tools, settings, plugins or session storage of its own.
    expect(fake.queries[0]).toMatchObject({
      tools: [],
      settingSources: [],
      plugins: [],
      persistSession: false,
      strictMcpConfig: true,
      permissionMode: 'default',
      systemPrompt: 'Host prompt',
    });
    expect(fake.queries[0]!.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(fake.queries[0]!.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(JSON.stringify(fake.queries[0]!.env)).not.toContain('synthetic-credential');
    // The conversation keeps its process and scratch directory until it closes.
    expect(fake.launches[0]!.terminate.aborted).toBe(false);
    expect(readdirSync(scratchRoot)).toHaveLength(1);
    await native.close();
    expect(fake.launches[0]!.terminate.aborted).toBe(true);
    expect(readdirSync(scratchRoot)).toEqual([]);
  });

  it('reports one usage event with both cache portions and the larger cumulative counts', async () => {
    const { provider: native } = provider({
      frames: [],
      final: 'Done.',
      finalUsage: {
        start: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 8 },
        delta: {
          input_tokens: 4,
          output_tokens: 2,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 5,
        },
      },
    });
    const { host, events } = fakeHost();
    await run(native, turnInput(), host);
    expect(events.filter((event) => event.kind === 'usage')).toEqual([
      {
        kind: 'usage',
        frameId: 'msg_1',
        usage: {
          promptTokens: 17,
          completionTokens: 2,
          totalTokens: 19,
          cacheReadTokens: 8,
          cacheWriteTokens: 5,
        },
      },
    ]);
  });

  it('fails the turn when a host tool call arrives without its native call identity', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1, { meta: 'absent' })]],
      final: 'Done.',
    });
    const { host, batches } = fakeHost();
    await expect(run(native, turnInput(), host)).rejects.toThrow(
      'a host tool call arrived without its native call identity',
    );
    // The frame was admitted, but no host result went back to the native runtime.
    expect(batches).toHaveLength(1);
    expect(fake.toolResults).toEqual([
      { id: 'toolu_1', isError: true, text: 'The host refused this call.' },
    ]);
  });

  describe('messages while a host call is held', () => {
    // The shape the pinned executable sends while a host call is held (seen in the qualification).
    const heartbeat = (id: string, extra: object = {}, n = 0) => ({
      type: 'tool_progress',
      tool_use_id: `${id}-heartbeat-${n}`,
      tool_name: 'mcp__host__act',
      parent_tool_use_id: id,
      elapsed_time_seconds: 30 * (n + 1),
      heartbeat: true,
      ...extra,
    });

    it('keeps the turn through liveness reports for the held call', async () => {
      const { provider: native, fake } = provider({
        frames: [
          [call('toolu_1', 1, { whileHeld: [heartbeat('toolu_1'), heartbeat('toolu_1', {}, 1)] })],
        ],
        final: 'Done.',
      });
      await expect(run(native, turnInput(), fakeHost().host)).resolves.toMatchObject(
        completed('Done.'),
      );
      expect(fake.toolResults).toEqual([
        { id: 'toolu_1', isError: false, text: 'done:{"value":1}' },
      ]);
    });

    it.each([
      ['a call the host never admitted', heartbeat('toolu_9')],
      ['a nested agent', heartbeat('toolu_1', { subagent_type: 'general' })],
      ['a background task', heartbeat('toolu_1', { task_id: 'task_1' })],
      ['another parent', heartbeat('toolu_1', { parent_tool_use_id: 'toolu_agent' })],
      ['an identity not derived from the call', heartbeat('toolu_1', { tool_use_id: 'toolu_x' })],
      ['a report that is not a liveness report', heartbeat('toolu_1', { heartbeat: false })],
      [
        'a nested model message',
        {
          type: 'assistant',
          parent_tool_use_id: 'toolu_1',
          message: { id: 'msg_nested', content: [] },
        },
      ],
    ])('refuses progress from %s as nested agent activity', async (_label, held) => {
      const { provider: native } = provider({
        frames: [[call('toolu_1', 1, { whileHeld: [held] })]],
        final: 'Done.',
      });
      await expect(run(native, turnInput(), fakeHost().host)).rejects.toThrow(
        'the native runtime started nested agent activity',
      );
    });
  });

  it('fails the turn when a host tool call bypassed the permission gate', async () => {
    const { provider: native } = provider({
      frames: [[call('toolu_1', 1, { permission: 'skip' })]],
      final: 'Done.',
    });
    await expect(run(native, turnInput(), fakeHost().host)).rejects.toThrow(
      'host tool call toolu_1 bypassed the permission gate',
    );
  });

  it('fails the turn when a permission request differs from the admitted frame', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1, { permissionInput: { value: 99 } })]],
      final: 'Done.',
    });
    await expect(run(native, turnInput(), fakeHost().host)).rejects.toThrow(
      'differs from the admitted frame',
    );
    expect(await fake.permissions[0]!.decision).toMatchObject({
      behavior: 'deny',
      interrupt: true,
    });
  });

  it('holds every permission until the whole frame is known', async () => {
    const order: string[] = [];
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2)]],
      final: 'Done.',
      beforeMessageStop: async () => {
        for (const { id, decision } of fake.permissions) void decision.then(() => order.push(id));
        // The provider has taken every earlier message; a decision would follow through promises.
        await pause();
        order.push('the frame ends');
      },
    });
    const { host, batches } = fakeHost();
    await run(native, turnInput(), host);
    expect(order).toEqual(['the frame ends', 'toolu_1', 'toolu_2']);
    expect(batches[0]!.toolCalls.map((toolCall) => toolCall.id)).toEqual(['toolu_1', 'toolu_2']);
  });

  it('refuses a native tool inventory beyond the host tools before any host effect', async () => {
    const { provider: native } = provider({
      tools: ['mcp__host__act', 'Bash'],
      frames: [[call('toolu_1', 1)]],
      final: 'Done.',
    });
    const { host, batches } = fakeHost();
    await expect(run(native, turnInput(), host)).rejects.toThrow(
      'the native tool inventory is not the host',
    );
    expect(batches).toEqual([]);
  });

  it('refuses a model call to a tool the host did not offer before any host effect', async () => {
    const { provider: native } = provider({
      frames: [[call('toolu_1', 1), { id: 'toolu_2', name: 'Bash', input: { command: 'true' } }]],
      final: 'Done.',
    });
    const { host, batches } = fakeHost();
    await expect(run(native, turnInput(), host)).rejects.toThrow(
      'the model asked for Bash, which the host did not offer',
    );
    expect(batches).toEqual([]);
  });

  it('keeps a host failure even though the native runtime reports success', async () => {
    const { provider: native } = provider({ frames: [[call('toolu_1', 1)]], final: 'Done.' });
    const failure = new Error('host journal refused the frame');
    await expect(run(native, turnInput(), fakeHost({ fail: failure }).host)).rejects.toBe(failure);
  });

  it('latches at once when the host returns no receipt for an admitted call', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2)]],
      final: 'Done.',
    });
    await expect(
      run(native, turnInput(), fakeHost({ omitReceiptFor: 'toolu_2' }).host),
    ).rejects.toThrow('the host returned no receipt for toolu_2');
    // The latched turn answers nothing further, though the native runtime reports success.
    await fake.ended;
    expect(fake.toolResults).toEqual([
      { id: 'toolu_1', isError: true, text: 'The turn has ended.' },
      { id: 'toolu_2', isError: true, text: 'The turn has ended.' },
    ]);
  });

  it('fails when the native runtime ends without receiving every host result', async () => {
    const { provider: native } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2, { handle: false })]],
      final: 'Done.',
    });
    await expect(run(native, turnInput(), fakeHost().host)).rejects.toThrow(
      'ended before receiving the host result for toolu_2',
    );
  });

  it('refuses earlier conversation in a first turn and a missing credential before starting a process', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const host = fakeHost().host;
    const earlier = turnInput();
    await expect(
      run(
        native,
        {
          ...earlier,
          history: [
            earlier.history[0]!,
            text('user', 'Before', 'u0'),
            text('assistant', 'Answer', 'a0'),
          ],
        },
        host,
      ),
    ).rejects.toThrow('earlier conversation cannot be rebuilt');
    await expect(
      run(
        native,
        turnInput({
          binding: {
            version: 1,
            sessionId: 's',
            connectionId: 'c',
            revision: 0,
            actionFrontier: ['a'],
            frameIds: [],
          },
        }),
        host,
      ),
    ).rejects.toThrow('a first turn cannot carry committed frames or actions');
    const unconfigured = new NativeRuntimeProvider(
      {
        name: 'native-runtime',
        credential: undefined,
        nativeRoot: '/fake/root',
        scratchRoot,
        maxLiveConnections: 4,
      },
      fake.dependencies,
    );
    expect(unconfigured.validateConfig()).toBe(false);
    await expect(run(unconfigured, turnInput(), host)).rejects.toThrow(
      'no credential is configured',
    );
    expect(fake.queries).toEqual([]);
  });

  it('names the setup as the cause of a refusal that stands until the setup changes', async () => {
    const { fake } = provider({ frames: [], final: 'Done.' });
    const prepared = (
      credential: string | undefined,
      dependencies: Partial<typeof fake.dependencies>,
    ) =>
      new NativeRuntimeProvider(
        {
          name: 'native-runtime',
          credential,
          nativeRoot: '/fake/root',
          scratchRoot,
          maxLiveConnections: 4,
        },
        { ...fake.dependencies, ...dependencies },
      ).prepare(turnInput(), fakeHost().host.signal);
    const cause = expect.any(ConfigurationError) as unknown;
    await expect(prepared(undefined, {})).rejects.toMatchObject({
      message: 'Provider Error (native-runtime): no credential is configured',
      cause,
    });
    const notInstalled = new ProviderError('the root is not installed', 'native-runtime');
    await expect(
      prepared('key', { loadRuntime: () => Promise.reject(notInstalled) }),
    ).rejects.toMatchObject({ message: notInstalled.message, cause });
  });

  it('refuses parts on the system text of a first turn before starting a process', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const input = turnInput();
    await expect(
      run(native, { ...input, history: input.history.map(withParts) }, fakeHost().host),
    ).rejects.toThrow('the native runtime receives text messages only');
    expect(fake.queries).toEqual([]);
  });

  it('changes nothing in preparing a turn: no process starts, no directory appears', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const { host } = fakeHost();
    const prepared = await native.prepare(turnInput(), host.signal);
    expect(prepared.kind).toBe('ready');
    expect(fake.queries).toEqual([]);
    expect(fake.launches).toEqual([]);
    expect(readdirSync(scratchRoot)).toEqual([]);
    // A turn the host never runs holds no room either.
    for (let at = 0; at < 6; at += 1)
      await expect(
        native.prepare(
          turnInput({ binding: { ...turnInput().binding, connectionId: `unrun-${at}` } }),
          host.signal,
        ),
      ).resolves.toMatchObject({ kind: 'ready' });
  });

  it('declares its port facts and implements the released port', () => {
    const { provider: native } = provider({ frames: [], final: 'Done.' });
    expectTypeOf(native).toExtend<IManagedRunProvider>();
    expect(native).toMatchObject({
      kind: 'managed-run',
      isolatesHelperRequests: true,
      continuation: { mode: 'live' },
    });
    expect(native.stopWithinMs).toBeGreaterThan(0);
  });

  it('reports that the runtime is working while it streams, and nothing after the outcome', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1)]],
      final: 'Done.',
      later: [{ frames: [], final: 'Second.' }],
      betweenTurns: (index, _options, { promptId, sessionId }) =>
        index === 0
          ? {
              type: 'command_lifecycle',
              state: 'completed',
              uuid: '00000000-0000-4000-8000-000000000004',
              command_uuid: promptId,
              session_id: sessionId,
            }
          : undefined,
    });
    const { host, events } = fakeHost();
    const first = turnInput();
    await run(native, first, host);
    expect(events.filter((event) => event.kind === 'activity').length).toBeGreaterThan(3);
    const reported = events.length;
    // Nothing follows, from a timer the turn left behind or from what the process sends next.
    vi.runOnlyPendingTimers();
    await fake.idle[0];
    const second = continuing(first, {
      frameIds: ['msg_1'],
      actionFrontier: ['action_toolu_1'],
      content: 'Next',
    });
    await expect(run(native, second, fakeHost().host)).resolves.toMatchObject(completed('Second.'));
    expect(events).toHaveLength(reported);
  });

  it('delivers the committed observation, attribution part included, to the native runtime', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1)]],
      final: 'First.',
      later: [{ frames: [[call('toolu_2', 2)]], final: 'Second.' }],
    });
    const observation = (toolCall: { id: string }) => ({
      content: '1',
      parts: [
        { type: 'text' as const, text: 'Source: host act' },
        { type: 'text' as const, text: `value for ${toolCall.id}` },
        { type: 'image_inline' as const, mimeType: 'image/png', data: 'AAAA' },
        { type: 'resource_link' as const, uri: 'fixture://doc', name: 'doc' },
      ],
      isError: false,
    });
    const first = turnInput();
    await run(native, first, fakeHost({ observation }).host);
    const second = continuing(first, {
      frameIds: ['msg_1'],
      actionFrontier: ['action_toolu_1'],
      content: 'Next',
    });
    // The host's history for the next turn holds the same attributed tool result.
    const history = [
      ...second.history.slice(0, -1),
      attributedToolResult('toolu_1'),
      second.history.at(-1)!,
    ];
    await expect(
      run(native, { ...second, history }, fakeHost({ observation }).host),
    ).resolves.toMatchObject(completed('Second.'));
    expect(fake.userMessages).toEqual(['Do it', 'Next']);
    expect(fake.toolContents).toEqual([
      {
        id: 'toolu_1',
        content: [
          { type: 'text', text: '1' },
          { type: 'text', text: 'Source: host act' },
          { type: 'text', text: 'value for toolu_1' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          { type: 'text', text: expect.stringContaining('Resource reference (not fetched)') },
        ],
      },
      {
        id: 'toolu_2',
        content: [
          { type: 'text', text: '1' },
          { type: 'text', text: 'Source: host act' },
          { type: 'text', text: 'value for toolu_2' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          { type: 'text', text: expect.stringContaining('Resource reference (not fetched)') },
        ],
      },
    ]);
  });

  it('delivers a failed observation as an error beside its text', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1)]],
      final: 'Done.',
    });
    await run(
      native,
      turnInput(),
      fakeHost({ observation: () => ({ content: 'Error: the host action failed', isError: true }) })
        .host,
    );
    expect(fake.toolResults).toEqual([
      { id: 'toolu_1', isError: true, text: 'Error: the host action failed' },
    ]);
  });

  describe('resuming a conversation from its saved position', () => {
    const NATIVE_MESSAGE = '00000000-0000-4000-8000-0000000000a1';
    const stateRoot = () => join(scratchRoot, 'state');
    /** Where the host keeps one connection's private directory, as a journal store would. */
    const restartStorage = (connection: { sessionId: string; connectionId: string }) => {
      const directory = join(
        stateRoot(),
        'connections',
        connection.sessionId,
        connection.connectionId,
      );
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      return { directory, stateRoot: stateRoot() };
    };
    const restartable = (script: IFakeScript) => {
      const fake = fakeNativeRuntime(script);
      const native = new NativeRuntimeProvider(
        {
          name: 'native-runtime',
          credential: 'synthetic-credential',
          credentialReference: ['synthetic-reference'],
          nativeRoot: '/fake/root',
          scratchRoot,
          maxLiveConnections: 4,
          restartStorage,
        },
        fake.dependencies,
      );
      created.push(native);
      return { fake, native };
    };
    const connectionId = '00000000-0000-4000-8000-000000000001';
    const first = (sessionId = 'session') =>
      turnInput({ binding: { ...turnInput().binding, sessionId, connectionId } });
    const afterFirst = (input: IManagedTurnInput): IManagedConnectionBinding =>
      advanceManagedBinding(input.binding, { frameIds: [], actionIds: [] })!;
    /** The private transcript the native process left, as the executable writes it. */
    const writeTranscript = (cwd: string, nativeSessionId: string) => {
      const directory = join(cwd, 'config', 'projects', 'workspace');
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, `${nativeSessionId}.jsonl`),
        `${JSON.stringify({ sessionId: nativeSessionId, type: 'assistant', uuid: NATIVE_MESSAGE, isSidechain: false })}\n`,
      );
    };
    const settled = async (sessionId = 'session') => {
      const made = restartable({
        frames: [],
        final: 'First.',
        reportAssistant: { uuid: NATIVE_MESSAGE },
      });
      const input = first(sessionId);
      await run(made.native, input, fakeHost().host);
      const query = made.fake.queries[0]!;
      const nativeSessionId = 'sessionId' in query ? query.sessionId : '';
      writeTranscript(query.cwd, nativeSessionId);
      return { ...made, input, nativeSessionId, committed: afterFirst(input) };
    };
    const restarting = (
      input: IManagedTurnInput,
      position: IManagedRestartPosition,
    ): IManagedTurnInput => ({
      ...input,
      history: [
        ...input.history,
        text('user', input.prompt, 'u1'),
        text('assistant', 'First.', 'msg_1'),
      ],
      prompt: 'Next',
      binding: afterFirst(input),
      restart: position,
    });

    it('accepts a session id with a dot and keeps the private transcript under the host directory', async () => {
      const { native, fake, input } = await settled('session.with.dot');
      expect(native.continuation.mode).toBe('restartable');
      expect(fake.queries[0]!.cwd.startsWith(join(realpathSync(stateRoot()), 'connections'))).toBe(
        true,
      );
      expect(fake.queries[0]).toMatchObject({ persistSession: true });
      expect(input.binding.sessionId).toBe('session.with.dot');
    });

    it.skipIf(NO_DURABLE_DIRECTORY)(
      'proves a position after a settled turn, keeps its transcript once the host sealed it, and resumes from it',
      async () => {
        const { native, fake, input, committed, nativeSessionId } = await settled();
        const continuation = native.continuation;
        if (continuation.mode !== 'restartable') throw new Error('expected a restartable provider');
        const position = continuation.position(committed);
        expect(position).toMatchObject({
          claims: { after: 'completed', messageId: 'msg_1' },
          state: {
            kind: 'native-transcript',
            version: 1,
            value: { after: 'completed', nativeSessionId, nativeMessageId: NATIVE_MESSAGE },
          },
        });
        expect(position?.state.value['nativeTranscriptDigest']).toMatch(/^[0-9a-f]{64}$/u);
        // A position for a binding the connection is not at is not proved.
        expect(continuation.position({ ...committed, revision: 5 })).toBeUndefined();
        continuation.sealed(committed);
        const scratch = fake.queries[0]!.cwd;
        continuation.release(connectionId);
        expect(fake.launches[0]!.terminate.aborted).toBe(true);
        expect(readdirSync(scratch)).toContain('config');

        // A new process attaches to the sealed transcript at the host's verified position.
        const resumedRun = restartable({ frames: [], final: 'Resumed.' });
        const restart = restarting(input, position!);
        const prepared = await resumedRun.native.prepare(restart, new AbortController().signal);
        expect(prepared.kind).toBe('ready');
        expect(resumedRun.fake.queries).toEqual([]);
        if (prepared.kind !== 'ready') return;
        await expect(prepared.turn.run(fakeHost().host)).resolves.toMatchObject(
          completed('Resumed.'),
        );
        expect(resumedRun.fake.queries[0]).toMatchObject({
          resume: nativeSessionId,
          persistSession: true,
        });
        expect(resumedRun.fake.userMessages).toEqual(['Next']);
      },
    );

    it.skipIf(NO_DURABLE_DIRECTORY)(
      'refuses a saved subscription transcript before a new process starts',
      async () => {
        const { native, fake, input, committed } = await settled();
        const continuation = native.continuation;
        if (continuation.mode !== 'restartable') throw new Error('expected a restartable provider');
        const position = continuation.position(committed)!;
        continuation.sealed(committed);
        continuation.release(connectionId);

        const current = fake.queries[0]!.cwd;
        const legacyRoute = [
          'native-runtime',
          `${PINNED_NATIVE_RUNTIME.sdkVersion}+${PINNED_NATIVE_RUNTIME.executableVersion}`,
          '/fake/root',
          input.model,
          null,
          ['synthetic-reference'],
        ];
        const legacy = join(
          dirname(current),
          createHash('sha256').update(JSON.stringify(legacyRoute)).digest('hex'),
        );
        expect(legacy).not.toBe(current);
        renameSync(current, legacy);

        const resumed = restartable({ frames: [], final: 'Resumed.' });
        await expect(
          resumed.native.prepare(restarting(input, position), new AbortController().signal),
        ).rejects.toThrow('the private native transcript no longer matches the saved position');
        expect(resumed.fake.queries).toEqual([]);
      },
    );

    it.skipIf(NO_DURABLE_DIRECTORY)(
      'removes the transcript of a connection whose position was never sealed',
      async () => {
        const { native, fake, committed } = await settled();
        const continuation = native.continuation;
        if (continuation.mode !== 'restartable') throw new Error('expected a restartable provider');
        expect(continuation.position(committed)).toBeDefined();
        const scratch = fake.queries[0]!.cwd;
        continuation.release(connectionId);
        expect(() => readdirSync(scratch)).toThrow();
      },
    );

    it.skipIf(NO_DURABLE_DIRECTORY)(
      'refuses a position this provider did not write, one the claims contradict, and a changed transcript',
      async () => {
        const { native, input, committed } = await settled();
        const continuation = native.continuation;
        if (continuation.mode !== 'restartable') throw new Error('expected a restartable provider');
        const position = continuation.position(committed)!;
        continuation.sealed(committed);
        continuation.release(connectionId);
        const attach = (restart: IManagedRestartPosition) =>
          restartable({ frames: [], final: 'Resumed.' }).native.prepare(
            restarting(input, restart),
            new AbortController().signal,
          );
        const notMine = 'is not one this provider wrote';
        await expect(
          attach({ ...position, state: { ...position.state, kind: 'other' } }),
        ).rejects.toThrow(notMine);
        await expect(
          attach({ ...position, state: { ...position.state, version: 2 } }),
        ).rejects.toThrow(notMine);
        await expect(
          attach({
            ...position,
            state: { ...position.state, value: { ...position.state.value, extra: 1 } },
          }),
        ).rejects.toThrow(notMine);
        await expect(
          attach({ ...position, claims: { after: 'rejected', messageId: NATIVE_MESSAGE } }),
        ).rejects.toThrow(notMine);
        await expect(
          attach({
            ...position,
            state: {
              ...position.state,
              value: { ...position.state.value, nativeTranscriptDigest: '0'.repeat(64) },
            },
          }),
        ).rejects.toThrow('the private native transcript no longer matches the saved position');
      },
    );

    it.skipIf(NO_DURABLE_DIRECTORY)(
      'refuses to attach a position where nothing can be restarted or where the connection still lives',
      async () => {
        const { native, input, committed } = await settled();
        const continuation = native.continuation;
        if (continuation.mode !== 'restartable') throw new Error('expected a restartable provider');
        const position = continuation.position(committed)!;
        // The connection is still live in this provider.
        await expect(
          native.prepare(restarting(input, position), new AbortController().signal),
        ).rejects.toThrow('the host cannot attach this native restart position');
        // A provider with no restart storage answers 'live' and attaches nothing.
        const live = provider({ frames: [], final: 'Done.' }).provider;
        expect(live.continuation.mode).toBe('live');
        await expect(
          live.prepare(restarting(input, position), new AbortController().signal),
        ).rejects.toThrow('the host cannot attach this native restart position');
      },
    );
  });

  describe('continuing a conversation on its live process', () => {
    const later = [{ frames: [[call('toolu_2', 2)]], final: 'Second.' }];
    const script = (extra: Partial<IFakeScript> = {}): IFakeScript => ({
      frames: [[call('toolu_1', 1)]],
      final: 'First.',
      later,
      ...extra,
    });
    const first = turnInput();
    const afterFirst = { frameIds: ['msg_1'], actionFrontier: ['action_toolu_1'] };

    it('serves committed turns on one process and feeds only the new user message', async () => {
      const { provider: native, fake } = provider({
        ...script(),
        later: [...later, { frames: [[call('toolu_3', 3)]], final: 'Third.' }],
      });
      expect(native.continuation.mode).toBe('live');
      expect(await run(native, first, fakeHost().host)).toMatchObject(completed('First.'));
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      expect(await run(native, second, fakeHost().host)).toMatchObject(
        completed('Second.', 'msg_4'),
      );
      const third = continuing(second, {
        frameIds: ['msg_1', 'msg_3'],
        actionFrontier: ['action_toolu_1', 'action_toolu_2'],
        content: 'Last',
      });
      expect(await run(native, third, fakeHost().host)).toMatchObject(completed('Third.'));
      expect(fake.queries).toHaveLength(1);
      expect(fake.launches).toHaveLength(1);
      expect(fake.userMessages).toEqual(['Do it', 'Next', 'Last']);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it('continues after a committed tool result with parts and sends only the new user text', async () => {
      const { provider: native, fake } = provider(script());
      await run(native, first, fakeHost().host);
      const valid = continuing(first, { ...afterFirst, content: 'Next' });
      const history = [
        ...valid.history.slice(0, -1),
        attributedToolResult('toolu_1'),
        valid.history.at(-1)!,
      ];
      expect(await run(native, { ...valid, history }, fakeHost().host)).toMatchObject(
        completed('Second.'),
      );
      expect(fake.userMessages).toEqual(['Do it', 'Next']);
    });

    it('verifies the tool inventory again when the process reports it again', async () => {
      const { provider: native } = provider(script({ initEachTurn: true }));
      await run(native, first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      expect(await run(native, second, fakeHost().host)).toMatchObject(completed('Second.'));
    });

    it('refuses a second turn while one is running without touching it', async () => {
      const { provider: native } = provider(script());
      await run(native, first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      const running = run(native, second, fakeHost().host);
      await expect(run(native, second, fakeHost().host)).rejects.toThrow('already running');
      expect(await running).toMatchObject(completed('Second.'));
    });

    const mutations: [string, string, (input: IManagedTurnInput) => Partial<IManagedTurnInput>][] =
      [
        [
          'a different session',
          'different session',
          (input) => ({ binding: { ...input.binding, sessionId: 'other' } }),
        ],
        [
          'a different revision',
          'committed revision',
          (input) => ({ binding: { ...input.binding, revision: 2 } }),
        ],
        [
          'different frames',
          'differ from what the native connection recorded',
          (input) => ({ binding: { ...input.binding, frameIds: ['msg_9'] } }),
        ],
        [
          'different actions',
          'differ from what the native connection recorded',
          (input) => ({ binding: { ...input.binding, actionFrontier: [] } }),
        ],
        ['a different model', 'different model', () => ({ model: 'other-model' })],
        [
          'different system text',
          'system text differs',
          (input) => ({
            history: [
              { ...input.history[0]!, content: 'Another prompt' },
              ...input.history.slice(1),
            ],
          }),
        ],
        [
          'a changed previous prompt',
          'does not continue the previous prompt',
          (input) => ({
            history: [input.history[0]!, text('user', 'Edited', 'u'), ...input.history.slice(2)],
          }),
        ],
        [
          'a user message between the prompts',
          'more than assistant and tool messages',
          (input) => ({ history: [...input.history, text('user', 'Extra', 'ux')] }),
        ],
        [
          'parts on the system text',
          'text messages only',
          (input) => ({ history: [withParts(input.history[0]!), ...input.history.slice(1)] }),
        ],
        [
          'a different tool set',
          'differ from the ones the native connection started with',
          () => ({ tools: [{ ...ACT_TOOL, description: 'Changed' }] }),
        ],
      ];

    it.each(mutations)(
      'refuses %s before any native input and leaves the connection as it was',
      async (_label, reason, mutate) => {
        const { provider: native, fake } = provider(script());
        await run(native, first, fakeHost().host);
        const valid = continuing(first, { ...afterFirst, content: 'Next' });
        await expect(run(native, { ...valid, ...mutate(valid) }, fakeHost().host)).rejects.toThrow(
          reason,
        );
        expect(fake.userMessages).toEqual(['Do it']);
        expect(fake.launches[0]!.terminate.aborted).toBe(false);
        // The turn the host's own record describes still continues.
        await expect(run(native, valid, fakeHost().host)).resolves.toMatchObject(
          completed('Second.'),
        );
        expect(fake.userMessages).toEqual(['Do it', 'Next']);
      },
    );

    it('answers that a connection the provider does not hold has ended', async () => {
      const { provider: native, fake } = provider(script());
      const valid = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(native.prepare(valid, fakeHost().host.signal)).resolves.toEqual({
        kind: 'refused',
        reason: 'connection-ended',
      });
      await expect(run(native, valid, fakeHost().host)).rejects.toThrow(
        'refused: connection-ended',
      );
      expect(fake.queries).toEqual([]);
    });

    it('kills the process of a failed turn and refuses to continue it', async () => {
      const { provider: native, fake } = provider(script());
      await run(native, first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      const failure = new Error('host journal refused the frame');
      await expect(run(native, second, fakeHost({ fail: failure }).host)).rejects.toBe(failure);
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(readdirSync(scratchRoot)).toEqual([]);
      const third = continuing(second, {
        frameIds: ['msg_1', 'msg_3'],
        actionFrontier: ['action_toolu_1', 'action_toolu_2'],
        content: 'Again',
      });
      await expect(run(native, third, fakeHost().host)).rejects.toThrow(
        'refused: connection-ended',
      );
    });

    it('does not leave a host abort after a finished turn to kill the process', async () => {
      const { provider: native, fake } = provider(script());
      const { host, abort } = fakeHost();
      await run(native, first, host);
      abort();
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      expect(await run(native, second, fakeHost().host)).toMatchObject(completed('Second.'));
    });

    it('leaves the connection alone when the host aborted before the turn reached the process', async () => {
      const { provider: native, fake } = provider(script());
      await run(native, first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      // Aborted while the turn is prepared: nothing was decided, nothing changes.
      const preparing = fakeHost();
      preparing.abort();
      await expect(native.prepare(second, preparing.host.signal)).rejects.toThrow(
        'the host aborted the turn',
      );
      // Aborted between the preparation and the run: the process never receives the prompt.
      const running = fakeHost();
      const prepared = await native.prepare(second, running.host.signal);
      running.abort();
      if (prepared.kind !== 'ready') throw new Error('expected a ready preparation');
      await expect(prepared.turn.run(running.host)).rejects.toThrow('the host aborted the turn');
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
      expect(fake.userMessages).toEqual(['Do it']);
      await expect(run(native, second, fakeHost().host)).resolves.toMatchObject(
        completed('Second.'),
      );
    });

    it('removes the scratch directory when the host process ends while the connection owns it', async () => {
      const { provider: native } = provider(script());
      await run(native, first, fakeHost().host);
      expect(readdirSync(scratchRoot)).toHaveLength(1);
      runProcessEndNow();
      expect(readdirSync(scratchRoot)).toEqual([]);
      await native.close();
    });

    it('closes the connection when the process sends a message between turns', async () => {
      const { provider: native, fake } = provider(
        script({ betweenTurns: () => ({ type: 'system', subtype: 'status' }) }),
      );
      await run(native, first, fakeHost().host);
      await terminated(fake);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(run(native, second, fakeHost().host)).rejects.toThrow(
        'refused: connection-ended',
      );
      expect(fake.userMessages).toEqual(['Do it']);
    });

    it('closes the connection when the process asks for a tool between turns', async () => {
      let decision: Promise<unknown> | undefined;
      const { provider: native, fake } = provider(
        script({
          betweenTurns: (_turn, options) => {
            decision = options.canUseTool(
              'mcp__host__act',
              { value: 1 },
              {
                signal: new AbortController().signal,
                toolUseID: 'toolu_stray',
                mcpServer: { name: 'host', source: 'sdk' },
              },
            );
            return undefined;
          },
        }),
      );
      await run(native, first, fakeHost().host);
      await terminated(fake);
      expect(await decision).toMatchObject({ behavior: 'deny', interrupt: true });
    });

    it('ends a connection whose process ends between turns', async () => {
      const { provider: native, fake } = provider({
        frames: [[call('toolu_1', 1)]],
        final: 'First.',
        later: [],
      });
      await run(native, first, fakeHost().host);
      // The stand-in ends its stream when asked for a turn it has no script for.
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(run(native, second, fakeHost().host)).rejects.toThrow(
        'the native process ended',
      );
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
    });

    const conversations = (names: readonly string[]) =>
      names.map((name) =>
        turnInput({
          binding: { ...first.binding, sessionId: `session-${name}`, connectionId: `conn-${name}` },
        }),
      );

    it('ends one connection when the host releases it', async () => {
      const { provider: native, fake } = provider(script());
      const [a, b] = conversations(['a', 'b']);
      await run(native, a!, fakeHost().host);
      await run(native, b!, fakeHost().host);
      release(native, 'conn-a');
      expect(fake.launches.map((launch) => launch.terminate.aborted)).toEqual([true, false]);
      expect(readdirSync(scratchRoot)).toHaveLength(1);
      await expect(
        native.prepare(continuing(a!, { ...afterFirst, content: 'Next' }), fakeHost().host.signal),
      ).resolves.toEqual({ kind: 'refused', reason: 'connection-ended' });
      // Releasing a connection the provider no longer holds is not an error.
      expect(() => release(native, 'conn-a')).not.toThrow();
    });

    it('refuses a fifth conversation at the limit while four stay alive, and a released one frees a slot', async () => {
      const { provider: native, fake } = provider(script());
      const [a, b, c, d, e] = conversations(['a', 'b', 'c', 'd', 'e']);
      for (const input of [a!, b!, c!, d!]) await run(native, input, fakeHost().host);
      // Neither a prepared turn nor a conversation using its process makes room: nobody is evicted.
      await expect(run(native, e!, fakeHost().host)).rejects.toThrow(
        'too many native conversations are running at once',
      );
      expect(fake.launches.map((launch) => launch.terminate.aborted)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      expect(fake.queries).toHaveLength(4);
      // The four continue; a later turn of the first is not a fifth conversation.
      await expect(
        run(native, continuing(a!, { ...afterFirst, content: 'Next' }), fakeHost().host),
      ).resolves.toMatchObject(completed('Second.'));
      release(native, 'conn-c');
      await expect(run(native, e!, fakeHost().host)).resolves.toMatchObject(completed('First.'));
      expect(fake.launches.map((launch) => launch.terminate.aborted)).toEqual([
        false,
        false,
        true,
        false,
        false,
      ]);
    });

    it('refuses a conversation that the limit let prepare but another took the room before it ran', async () => {
      const { provider: native } = provider(script());
      const [a, b, c, d, e] = conversations(['a', 'b', 'c', 'd', 'e']);
      const signal = fakeHost().host.signal;
      const prepared = await native.prepare(e!, signal);
      for (const input of [a!, b!, c!, d!]) await run(native, input, fakeHost().host);
      if (prepared.kind !== 'ready') throw new Error('expected a ready preparation');
      await expect(prepared.turn.run(fakeHost().host)).rejects.toThrow(
        'too many native conversations are running at once',
      );
    });

    // A scratch directory cannot be removed from a parent its owner may not change; root can.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'unregisters a connection whose directory could not be removed',
      async () => {
        const { provider: native, fake } = provider(script());
        const [a, b, c, d, e] = conversations(['a', 'b', 'c', 'd', 'e']);
        for (const input of [a!, b!, c!, d!]) await run(native, input, fakeHost().host);
        chmodSync(scratchRoot, 0o500);
        try {
          expect(() => release(native, 'conn-a')).not.toThrow();
        } finally {
          chmodSync(scratchRoot, 0o700);
        }
        expect(fake.launches[0]!.terminate.aborted).toBe(true);
        // Its room is free again although its directory stays behind.
        await expect(run(native, e!, fakeHost().host)).resolves.toMatchObject(completed('First.'));
        await expect(
          native.prepare(
            continuing(a!, { ...afterFirst, content: 'Next' }),
            fakeHost().host.signal,
          ),
        ).resolves.toEqual({ kind: 'refused', reason: 'connection-ended' });
      },
    );

    it('kills every process when the provider closes', async () => {
      const { provider: native, fake } = provider(script());
      for (const name of ['a', 'b'])
        await run(
          native,
          turnInput({
            binding: { ...first.binding, sessionId: `s-${name}`, connectionId: `c-${name}` },
          }),
          fakeHost().host,
        );
      await native.close();
      expect(fake.launches.map((launch) => launch.terminate.aborted)).toEqual([true, true]);
      expect(readdirSync(scratchRoot)).toEqual([]);
    });
  });

  // The launcher confines the process with a sandbox profile, which macOS refuses to a process that
  // already runs under another one. The probe applies a profile of its own that forbids nothing the
  // stand-in needs, so a fault in the product's profile still fails these tests.
  const PROBE_PROFILE = '(version 1)(allow default)(deny file-read* (literal "/sandbox-probe"))';
  const canApplySandboxProfile =
    process.platform === 'darwin' &&
    spawnSync('/usr/bin/sandbox-exec', ['-p', PROBE_PROFILE, '/usr/bin/true']).status === 0;

  describe.skipIf(!canApplySandboxProfile)('the native process of a failed turn', () => {
    // A stand-in that writes as soon as it runs and runs until signalled. The clock stands still, so
    // the native SDK's own stop, which signals the process only after a wait, never comes: what ends
    // it is the provider's kill.
    // Built per test: a skipped block's body still runs where the stand-in does not exist.
    const launch = () => ({ executable: standInExecutable('/usr/bin/yes'), args: [] });
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    });

    it('is killed at once when a cancelled turn is not stopped in time', async () => {
      const { host, abort } = fakeHost();
      const GRACE_MS = 50;
      const { provider: native, fake } = provider(
        {
          frames: [],
          final: '',
          launch: launch(),
          stop: {
            stall: [],
            onInterrupt: [],
            reached: () => {
              abort();
              vi.advanceTimersByTime(GRACE_MS);
            },
          },
        },
        GRACE_MS,
      );
      await expect(run(native, turnInput(), host)).rejects.toThrow(
        'did not stop the cancelled turn in time',
      );
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(await fake.processes[0]!.exited).toBe('SIGKILL');
    });

    it('leads a process group of its own, which the end of the host process kills', async () => {
      const working = Promise.withResolvers<void>();
      const { provider: native, fake } = provider({
        frames: [],
        final: '',
        launch: launch(),
        stop: { stall: [], onInterrupt: [], reached: working.resolve },
      });
      const running = run(native, turnInput(), fakeHost().host);
      await Promise.race([working.promise, running]);
      // The host process ends while the native process works; nothing else ends it.
      runProcessEndNow();
      expect(await fake.processes[0]!.exited).toBe('SIGKILL');
      expect(readdirSync(scratchRoot)).toEqual([]);
      // The scripted stream cannot notice its process ending; closing the provider ends the turn.
      await native.close();
      await expect(running).rejects.toThrow('the provider was closed');
    });

    it('is killed at once when the provider latches a refusal', async () => {
      const { provider: native, fake } = provider({
        frames: [[call('toolu_1', 1), { id: 'toolu_2', name: 'Bash', input: { command: 'true' } }]],
        final: 'Done.',
        launch: launch(),
      });
      await expect(run(native, turnInput(), fakeHost().host)).rejects.toThrow('did not offer');
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(await fake.processes[0]!.exited).toBe('SIGKILL');
    });
  });

  describe('a cancelled turn', () => {
    // How long a stop may take is held against a clock only the test moves.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    });

    const stream = (event: object) => ({ type: 'stream_event', parent_tool_use_id: null, event });
    const begin = (id: string) =>
      stream({
        type: 'message_start',
        message: { id, usage: { input_tokens: 1, output_tokens: 1 } },
      });
    const textStream = (id: string, partial: string) => [
      begin(id),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      stream({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: partial },
      }),
    ];
    const toolStream = (id: string, callId: string, json: string, lead?: string) => [
      begin(id),
      ...(lead === undefined
        ? []
        : [
            stream({
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'text', text: lead },
            }),
            stream({ type: 'content_block_stop', index: 0 }),
          ]),
      stream({
        type: 'content_block_start',
        index: lead === undefined ? 0 : 1,
        content_block: { type: 'tool_use', id: callId, name: 'mcp__host__act', input: {} },
      }),
      stream({
        type: 'content_block_delta',
        index: lead === undefined ? 0 : 1,
        delta: { type: 'input_json_delta', partial_json: json },
      }),
    ];
    const messageStop = stream({ type: 'message_stop' });
    const abortedText = (id: string, partial: string) => ({
      type: 'assistant',
      parent_tool_use_id: null,
      aborted: true,
      message: { id, content: [{ type: 'text', text: partial }] },
    });
    const marker = (suffix = '') => ({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'text', text: `[Request interrupted by user${suffix}]` }],
      },
    });
    const toolResult = (id: string, isError: boolean) => ({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'stopped' }],
      },
    });
    const stopped = (reason = 'aborted_streaming') => ({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: reason,
    });
    const later = [{ frames: [[call('toolu_2', 2)]], final: 'Second.' }];
    const first = turnInput();
    /** A cancelled turn is attested as interrupted, with the reply it cut off when it kept one. */
    const cancelled = async (
      promise: Promise<TManagedTurnOutcome>,
    ): Promise<{ partial?: { id: string; content: string } }> => {
      const outcome = await promise;
      expect(outcome.kind).toBe('interrupted');
      return outcome as { kind: 'interrupted'; partial?: { id: string; content: string } };
    };

    it('stops the turn mid-text, keeps the process and the cut-off text, and continues', async () => {
      const { host, abort, batches } = fakeHost();
      const { provider: native, fake } = provider({
        frames: [],
        final: '',
        stop: {
          stall: textStream('msg_cut', 'Partial te'),
          reached: abort,
          onInterrupt: ({ promptId, resultIndex, sessionId }) => [
            abortedText('msg_cut', 'Partial te'),
            messageStop,
            marker(),
            {
              ...stopped(),
              user_message_uuid: promptId,
              result_index: resultIndex,
              session_id: sessionId,
              uuid: '00000000-0000-4000-8000-000000000009',
            },
            {
              type: 'command_lifecycle',
              state: 'cancelled',
              command_uuid: promptId,
              session_id: sessionId,
              uuid: '00000000-0000-4000-8000-000000000010',
            },
          ],
        },
        later,
      });
      const error = await cancelled(run(native, first, host));
      await fake.idle[0];
      expect(error.partial).toEqual({ id: 'msg_cut', content: 'Partial te' });
      expect(batches).toEqual([]);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
      expect(readdirSync(scratchRoot)).toHaveLength(1);
      const second = continuing(first, { frameIds: [], actionFrontier: [], content: 'Next' });
      await expect(run(native, second, fakeHost().host)).resolves.toMatchObject(
        completed('Second.'),
      );
      expect(fake.queries).toHaveLength(1);
      expect(fake.userMessages).toEqual(['Do it', 'Next']);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it('drops reasoning streamed after the cancel instead of failing the stop', async () => {
      const thinking = (text: string) =>
        stream({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: text },
        });
      const { host, abort, events, refused } = fakeHost();
      const { provider: native, fake } = provider({
        frames: [],
        final: '',
        stop: {
          stall: [
            begin('msg_think'),
            stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }),
            thinking('Weighing '),
          ],
          reached: abort,
          onInterrupt: [thinking('the options'), messageStop, marker(), stopped()],
        },
        later,
      });
      const error = await cancelled(run(native, first, host));
      expect(error.partial).toBeUndefined();
      expect(events.filter((event) => event.kind !== 'activity')).toEqual([
        { kind: 'thinking-delta', frameId: 'msg_think', text: 'Weighing ' },
      ]);
      // The stream stops reporting that the runtime is alive once the turn is cancelled.
      expect(refused).toEqual([]);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    /**
     * A turn cancelled while the host holds its call, run until the provider has taken the whole
     * stop. `ended` answers the turn with what the host had settled when it ended.
     */
    const cancelledWhileHeld = async (settle: 'reject' | 'resolve', interruptGraceMs?: number) => {
      const hold = Promise.withResolvers<void>();
      const { host, abort, settled } = fakeHost({ hold: { until: hold.promise, settle } });
      const made = provider(
        {
          frames: [[call('toolu_1', 1, { holdForInterrupt: true })]],
          final: '',
          stop: {
            reached: abort,
            onInterrupt: [
              toolResult('toolu_1', true),
              marker(' for tool use'),
              stopped('aborted_tools'),
            ],
          },
          later,
        },
        interruptGraceMs,
      );
      const ended = cancelled(run(made.provider, first, host)).then((outcome) => ({
        ...outcome,
        settled: [...settled],
      }));
      await Promise.race([made.fake.idle[0], ended]);
      return { ...made, letHostSettle: hold.resolve, ended };
    };

    it('lets the host settle a held call after the stop, past the grace for the stop itself', async () => {
      const GRACE_MS = 50;
      const { fake, letHostSettle, ended } = await cancelledWhileHeld('reject', GRACE_MS);
      vi.advanceTimersByTime(GRACE_MS * 4);
      letHostSettle();
      expect((await ended).settled).toEqual(['msg_1']);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it.each([
      ['completes', 'resolve', ['msg_1'], ['action_toolu_1']],
      ['fails', 'reject', ['msg_1'], []],
    ] as const)(
      'waits for a held host call that %s, then continues on a binding that includes what the host settled',
      async (_label, settle, frameIds, actionFrontier) => {
        const { provider: native, fake, letHostSettle, ended } = await cancelledWhileHeld(settle);
        letHostSettle();
        const { partial, settled } = await ended;
        // The turn ended only after the host settled the held call.
        expect(settled).toEqual(['msg_1']);
        expect(partial).toBeUndefined();
        expect(fake.launches[0]!.terminate.aborted).toBe(false);
        // The executable was told the call was stopped; the host's own record is what continues.
        expect(fake.toolResults).toEqual([]);
        const second = continuing(first, {
          frameIds: [...frameIds],
          actionFrontier: [...actionFrontier],
          content: 'Next',
        });
        await expect(run(native, second, fakeHost().host)).resolves.toMatchObject(
          completed('Second.'),
        );
        expect(fake.queries).toHaveLength(1);
      },
    );

    it('has no cut-off text when the cancel lands before the model produced output', async () => {
      const { host, abort } = fakeHost();
      const { provider: native, fake } = provider({
        frames: [],
        final: '',
        stop: { stall: [], reached: abort, onInterrupt: [marker(), stopped()] },
        later,
      });
      const error = await cancelled(run(native, first, host));
      expect(error.partial).toBeUndefined();
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it('submits nothing to the host when the cancel lands while a frame input streams', async () => {
      const { host, abort, batches } = fakeHost();
      const { provider: native, fake } = provider({
        frames: [],
        final: '',
        stop: {
          stall: toolStream('msg_cut', 'toolu_9', '{"val', 'Let me'),
          reached: abort,
          onInterrupt: [marker(' for tool use'), stopped()],
        },
        later,
      });
      const error = await cancelled(run(native, first, host));
      expect(batches).toEqual([]);
      expect(error.partial).toEqual({ id: 'msg_cut', content: 'Let me' });
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it('never admits a frame that completes after the cancel and accepts its stopped result', async () => {
      const { host, abort, batches } = fakeHost();
      const { provider: native, fake } = provider({
        frames: [],
        final: '',
        stop: {
          stall: toolStream('msg_cut', 'toolu_9', '{"value":9}'),
          reached: abort,
          onInterrupt: [
            stream({ type: 'content_block_stop', index: 0 }),
            messageStop,
            toolResult('toolu_9', true),
            marker(' for tool use'),
            stopped('aborted_tools'),
          ],
        },
        later,
      });
      await cancelled(run(native, first, host));
      expect(batches).toEqual([]);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    describe('refuses what the executable did not do as observed', () => {
      const frame = toolStream('msg_cut', 'toolu_9', '{"value":9}');
      const closeFrame = [stream({ type: 'content_block_stop', index: 0 }), messageStop];
      const cases: [string, object, readonly unknown[], string][] = [
        [
          'a non-error result for a call the host did not deliver',
          { stall: frame },
          [...closeFrame, toolResult('toolu_9', false), marker(), stopped()],
          'answered call toolu_9 without the host',
        ],
        [
          'a result for an unknown call',
          { stall: frame },
          [...closeFrame, toolResult('toolu_x', true), marker(), stopped()],
          'answered call toolu_x without the host',
        ],
        [
          'an unexpected user text',
          { stall: textStream('msg_cut', 'Hi') },
          [{ ...marker(), message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } }],
          'unexpected message while stopping the turn',
        ],
        [
          'a result with another subtype',
          { stall: [] },
          [marker(), { type: 'result', subtype: 'error_max_turns', is_error: true }],
          'ended the cancelled turn with error_max_turns',
        ],
        [
          'a result with another terminal reason',
          { stall: [] },
          [marker(), { ...stopped(), terminal_reason: 'tool_error' }],
          'ended the cancelled turn with error_during_execution (tool_error)',
        ],
      ];
      it.each(cases)('%s', async (_label, stop, onInterrupt, message) => {
        const { host, abort } = fakeHost();
        const { provider: native, fake } = provider({
          frames: [],
          final: '',
          stop: { ...stop, reached: abort, onInterrupt },
          later,
        });
        await expect(run(native, first, host)).rejects.toThrow(message);
        expect(fake.launches[0]!.terminate.aborted).toBe(true);
        expect(readdirSync(scratchRoot)).toEqual([]);
      });

      it('an interrupt() that rejects', async () => {
        const { host, abort } = fakeHost();
        const { provider: native, fake } = provider({
          frames: [],
          final: '',
          stop: { stall: [], reached: abort, onInterrupt: [], interruptRejects: true },
        });
        await expect(run(native, first, host)).rejects.toThrow('could not interrupt');
        expect(fake.launches[0]!.terminate.aborted).toBe(true);
      });

      it('no result within the grace period', async () => {
        const GRACE_MS = 50;
        const { host, abort } = fakeHost();
        const { provider: native, fake } = provider(
          {
            frames: [],
            final: '',
            stop: {
              stall: [],
              reached: () => {
                abort();
                vi.advanceTimersByTime(GRACE_MS);
              },
              onInterrupt: [],
            },
          },
          GRACE_MS,
        );
        await expect(run(native, first, host)).rejects.toThrow(
          'did not stop the cancelled turn in time',
        );
        expect(fake.launches[0]!.terminate.aborted).toBe(true);
      });

      it.each([
        {
          name: 'a mismatched result after the initial deadline',
          elapsedMs: 101,
          wrongPrompt: true,
          message: 'the late native stop did not confirm the cancelled turn',
        },
        {
          name: 'a matching result after the final deadline',
          elapsedMs: 301,
          wrongPrompt: false,
          message: 'the native runtime did not stop the cancelled turn in time',
        },
      ])(
        'rejects $name before any timer callback runs',
        async ({ elapsedMs, wrongPrompt, message }) => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          let now = 1_000;
          const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
          try {
            const { host, abort, batches } = fakeHost();
            const { provider: native, fake } = provider(
              {
                frames: [],
                final: '',
                stop: {
                  stall: [],
                  reached: () => {
                    abort();
                    // Elapsed time moves even while timer callbacks are suspended.
                    now += elapsedMs;
                  },
                  onInterrupt: ({ promptId, resultIndex, sessionId }) => [
                    {
                      ...stopped(),
                      user_message_uuid: wrongPrompt
                        ? '00000000-0000-4000-8000-000000000008'
                        : promptId,
                      result_index: resultIndex,
                      session_id: sessionId,
                      uuid: '00000000-0000-4000-8000-000000000009',
                    },
                  ],
                },
                later,
              },
              100,
              200,
            );

            await expect(run(native, first, host)).rejects.toThrow(message);
            expect(fake.launches[0]?.terminate.aborted).toBe(true);
            expect(batches).toEqual([]);
            const next = continuing(first, { frameIds: [], actionFrontier: [], content: 'Next' });
            await expect(run(native, next, fakeHost().host)).rejects.toThrow(
              'refused: connection-ended',
            );
            expect(fake.userMessages).toEqual(['Do it']);
          } finally {
            clock.mockRestore();
            vi.useRealTimers();
          }
        },
      );
    });

    describe('the binding of the turn after a cancel', () => {
      /** Turn one completes, turn two delivers a call and is cancelled mid-text. */
      const cancelledSecond = async () => {
        const { host, abort } = fakeHost();
        const made = provider({
          frames: [[call('toolu_1', 1)]],
          final: 'First.',
          later: [
            {
              frames: [[call('toolu_2', 2)]],
              final: '',
              stop: {
                stall: textStream('msg_cut', 'Partial'),
                reached: abort,
                onInterrupt: [abortedText('msg_cut', 'Partial'), marker(), stopped()],
              },
            },
            { frames: [], final: 'Third.' },
          ],
        });
        await run(made.provider, first, fakeHost().host);
        const second = continuing(first, {
          frameIds: ['msg_1'],
          actionFrontier: ['action_toolu_1'],
          content: 'Next',
        });
        const error = await cancelled(run(made.provider, second, host));
        expect(error.partial).toEqual({ id: 'msg_cut', content: 'Partial' });
        return { ...made, second };
      };
      const third = (
        second: IManagedTurnInput,
        frameIds: string[],
        actionFrontier: string[],
      ): IManagedTurnInput => continuing(second, { frameIds, actionFrontier, content: 'Last' });

      it('accepts the host record, which may hold more actions than were delivered', async () => {
        const { provider: native, second } = await cancelledSecond();
        const input = third(
          second,
          ['msg_1', 'msg_3'],
          ['action_toolu_1', 'action_toolu_2', 'action_stopped'],
        );
        await expect(run(native, input, fakeHost().host)).resolves.toMatchObject(
          completed('Third.'),
        );
      });

      it('accepts a shorter prefix when the last frame was not journaled', async () => {
        const { provider: native, second, fake } = await cancelledSecond();
        const input = third(second, ['msg_1'], ['action_toolu_1', 'action_toolu_2']);
        await expect(run(native, input, fakeHost().host)).resolves.toMatchObject(
          completed('Third.'),
        );
        expect(fake.launches[0]!.terminate.aborted).toBe(false);
      });

      it.each([
        ['frames that are not a prefix', ['msg_1', 'msg_x'], ['action_toolu_1', 'action_toolu_2']],
        ['fewer frames than were committed before', [], ['action_toolu_1', 'action_toolu_2']],
        ['a delivered action missing', ['msg_1', 'msg_3'], ['action_toolu_1']],
      ])('refuses %s and leaves the connection as it was', async (_label, frameIds, actions) => {
        const { provider: native, second, fake } = await cancelledSecond();
        await expect(
          run(native, third(second, frameIds, actions), fakeHost().host),
        ).rejects.toThrow('differs from what the native connection saw');
        expect(fake.launches[0]!.terminate.aborted).toBe(false);
        // The record the host really holds still continues it.
        const record = third(
          second,
          ['msg_1', 'msg_3'],
          ['action_toolu_1', 'action_toolu_2', 'action_stopped'],
        );
        await expect(run(native, record, fakeHost().host)).resolves.toMatchObject(
          completed('Third.'),
        );
      });
    });
  });

  it('refuses host tool names that cannot map one to one', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const twins = [ACT_TOOL, { ...ACT_TOOL, name: 'act.' }, { ...ACT_TOOL, name: 'act_' }];
    await expect(run(native, turnInput({ tools: twins }), fakeHost().host)).rejects.toThrow(
      'map to one native name',
    );
    expect(fake.queries).toEqual([]);
  });
});
