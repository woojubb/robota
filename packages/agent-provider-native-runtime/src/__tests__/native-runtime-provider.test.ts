import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ManagedTurnInterruptedError } from '@robota-sdk/agent-core';
import type { IManagedTurnInput, TUniversalMessage } from '@robota-sdk/agent-core';

import type { INativeRestartInput } from '../native-restart.js';
import { NativeRuntimeProvider } from '../native-runtime-provider.js';
import {
  ACT_TOOL,
  fakeHost,
  fakeNativeRuntime,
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

/** The input of the turn after `previous`: its history plus an answer and a new user message. */
function continuing(
  previous: IManagedTurnInput,
  turn: { frameIds: string[]; actionFrontier: string[]; content: string },
  overrides: Partial<IManagedTurnInput> = {},
): IManagedTurnInput {
  const revision = previous.binding.revision + 1;
  return {
    ...previous,
    messages: [
      ...previous.messages,
      text('assistant', `answer ${revision}`, `a${revision}`),
      text('user', turn.content, `u${revision}`),
    ],
    binding: {
      ...previous.binding,
      revision,
      frameIds: turn.frameIds,
      actionFrontier: turn.actionFrontier,
    },
    ...overrides,
  };
}

/** Wait until the native process of the n-th launch was told to terminate. */
const terminated = (fake: { launches: { terminate: AbortSignal }[] }, index = 0) =>
  vi.waitFor(() => expect(fake.launches[index]!.terminate.aborted).toBe(true));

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

describe('a positively identified native API rejection', () => {
  const failureId = '00000000-0000-4000-8000-000000000002';
  const failedTurn = (
    options: {
      status?: 400 | 403 | 422;
      assistant?: Record<string, unknown>;
      result?: Record<string, unknown>;
      frames?: IFakeScript['frames'];
      beforeFailure?: Record<string, unknown>;
    } = {},
  ): IFakeScript => ({
    frames: options.frames ?? [],
    final: '',
    terminalFailure: ({ sessionId, resultIndex, promptId }) => [
      ...['queued', 'started'].map((state) => ({
        type: 'command_lifecycle',
        state,
        uuid: '00000000-0000-4000-8000-000000000004',
        command_uuid: promptId,
        session_id: sessionId,
      })),
      {
        type: 'system',
        subtype: 'status',
        status: 'requesting',
        uuid: '00000000-0000-4000-8000-000000000005',
        user_message_uuids: [promptId],
        session_id: sessionId,
        ...options.beforeFailure,
      },
      {
        type: 'assistant',
        session_id: sessionId,
        uuid: failureId,
        user_message_uuid: promptId,
        api_error_status: options.status ?? 400,
        error: options.status === 403 ? 'authentication_failed' : 'unknown',
        message: {
          id: 'synthetic',
          content: [{ type: 'text', text: 'Backend detail excluded from the host error' }],
        },
        ...options.assistant,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: true,
        session_id: sessionId,
        uuid: '00000000-0000-4000-8000-000000000003',
        user_message_uuid: promptId,
        result_index: resultIndex,
        terminal_reason: 'api_error',
        api_error_status: options.status ?? 400,
        ...options.result,
      },
    ],
  });

  it.each([400, 403, 422] as const)(
    'accepts only the host error for %i and continues on the same native query',
    async (status) => {
      const acknowledged = vi.fn();
      const { provider: native, fake } = provider({
        ...failedTurn({ status }),
        later: [{ frames: [], final: 'Follow-up answer' }],
        betweenTurns: (index, _options, identity) => {
          if (index !== 0) return undefined;
          acknowledged();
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
      const failure = new Error('safe host error');
      const settleFailure = vi.fn(() => failure);
      const first = turnInput();
      const accepting = { ...host, settleFailure };
      await expect(native.run(first, accepting)).rejects.toBe(failure);
      expect(settleFailure).toHaveBeenCalledExactlyOnceWith({
        kind: 'api-rejected',
        messageId: failureId,
        ...(status === 400 ? {} : { status }),
      });
      await vi.waitFor(() => expect(acknowledged).toHaveBeenCalledOnce());
      await expect(
        native.run(
          continuing(first, { frameIds: [], actionFrontier: [], content: 'Follow up' }),
          host,
        ),
      ).resolves.toMatchObject({ content: 'Follow-up answer' });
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
    const settleFailure = vi.fn();
    const accepting = { ...host, settleFailure };
    await expect(native.run(turnInput(), accepting)).rejects.toThrow();
    expect(settleFailure).not.toHaveBeenCalled();
    expect(fake.launches[0]?.terminate.aborted).toBe(true);
  });

  it.each([
    { name: 'matching completion', expectContinuation: true, override: {} },
    { name: 'unrelated command', expectContinuation: false, override: { command_uuid: failureId } },
    { name: 'unknown payload', expectContinuation: false, override: { request: {} } },
  ])(
    'handles a post-result $name before the next prompt',
    async ({ expectContinuation, override }) => {
      const emitted = vi.fn();
      const { provider: native, fake } = provider({
        frames: [],
        final: 'Seed answer',
        later: [{ frames: [], final: 'Follow-up answer' }],
        betweenTurns: (index, _options, identity) => {
          if (index > 0) return undefined;
          emitted();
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
      await expect(native.run(first, host)).resolves.toMatchObject({ content: 'Seed answer' });
      await vi.waitFor(() => expect(emitted).toHaveBeenCalledOnce());
      const follow = continuing(first, { frameIds: [], actionFrontier: [], content: 'Follow up' });
      if (expectContinuation) {
        expect(fake.launches[0]?.terminate.aborted).toBe(false);
        await expect(native.run(follow, host)).resolves.toMatchObject({
          content: 'Follow-up answer',
        });
        expect(fake.queries).toHaveLength(1);
      } else {
        await terminated(fake);
        await expect(native.run(follow, host)).rejects.toThrow(/connection.+has ended/u);
      }
    },
  );

  it.each([400, 403, 422] as const)(
    'keeps older hosts fail closed on %i without the settlement capability',
    async (status) => {
      const { provider: native, fake } = provider(failedTurn({ status }));
      await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow(`HTTP ${status}`);
      expect(fake.launches[0]?.terminate.aborted).toBe(true);
    },
  );
});

describe('NativeRuntimeProvider', () => {
  it('admits a whole frame through the host and returns the native final answer', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2)]],
      final: 'Done.',
    });
    const { host, batches, events } = fakeHost();
    const result = await native.run(turnInput(), host);
    expect(result).toMatchObject({
      role: 'assistant',
      content: 'Done.',
      state: 'complete',
      id: 'msg_2',
    });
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
    expect(events.filter((event) => event.kind === 'usage').map((event) => event.frameId)).toEqual([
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
    await native.run(turnInput(), host);
    expect(events).toEqual([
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
    await expect(native.run(turnInput(), host)).rejects.toThrow(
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
      await expect(native.run(turnInput(), fakeHost().host)).resolves.toMatchObject({
        content: 'Done.',
      });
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
      await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow(
        'the native runtime started nested agent activity',
      );
    });
  });

  it('fails the turn when a host tool call bypassed the permission gate', async () => {
    const { provider: native } = provider({
      frames: [[call('toolu_1', 1, { permission: 'skip' })]],
      final: 'Done.',
    });
    await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow(
      'host tool call toolu_1 bypassed the permission gate',
    );
  });

  it('fails the turn when a permission request differs from the admitted frame', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1, { permissionInput: { value: 99 } })]],
      final: 'Done.',
    });
    await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow(
      'differs from the admitted frame',
    );
    expect(await fake.permissions[0]!.decision).toMatchObject({
      behavior: 'deny',
      interrupt: true,
    });
  });

  it('holds every permission until the whole frame is known', async () => {
    let decidedBeforeStop = false;
    const fake = fakeNativeRuntime({
      frames: [[call('toolu_1', 1), call('toolu_2', 2)]],
      final: 'Done.',
      beforeMessageStop: async () => {
        let settled = false;
        void fake.permissions[0]!.decision.then(() => {
          settled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        decidedBeforeStop = settled;
      },
    });
    const native = new NativeRuntimeProvider(
      { name: 'native-runtime', credential: 'c', nativeRoot: '/fake/root', scratchRoot },
      fake.dependencies,
    );
    const { host, batches } = fakeHost();
    await native.run(turnInput(), host);
    expect(decidedBeforeStop).toBe(false);
    expect(batches[0]!.toolCalls.map((toolCall) => toolCall.id)).toEqual(['toolu_1', 'toolu_2']);
  });

  it('refuses a native tool inventory beyond the host tools before any host effect', async () => {
    const { provider: native } = provider({
      tools: ['mcp__host__act', 'Bash'],
      frames: [[call('toolu_1', 1)]],
      final: 'Done.',
    });
    const { host, batches } = fakeHost();
    await expect(native.run(turnInput(), host)).rejects.toThrow(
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
    await expect(native.run(turnInput(), host)).rejects.toThrow(
      'the model asked for Bash, which the host did not offer',
    );
    expect(batches).toEqual([]);
  });

  it('keeps a host failure even though the native runtime reports success', async () => {
    const { provider: native } = provider({ frames: [[call('toolu_1', 1)]], final: 'Done.' });
    const failure = new Error('host journal refused the frame');
    await expect(native.run(turnInput(), fakeHost({ fail: failure }).host)).rejects.toBe(failure);
  });

  it('latches at once when the host returns no receipt for an admitted call', async () => {
    const { provider: native, fake } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2)]],
      final: 'Done.',
    });
    await expect(
      native.run(turnInput(), fakeHost({ omitReceiptFor: 'toolu_2' }).host),
    ).rejects.toThrow('the host returned no receipt for toolu_2');
    // The latched turn answers nothing further, though the native runtime reports success.
    await vi.waitFor(() =>
      expect(fake.toolResults).toEqual([
        { id: 'toolu_1', isError: true, text: 'The turn has ended.' },
        { id: 'toolu_2', isError: true, text: 'The turn has ended.' },
      ]),
    );
  });

  it('fails when the native runtime ends without receiving every host result', async () => {
    const { provider: native } = provider({
      frames: [[call('toolu_1', 1), call('toolu_2', 2, { handle: false })]],
      final: 'Done.',
    });
    await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow(
      'ended before receiving the host result for toolu_2',
    );
  });

  it('refuses earlier conversation in a first turn and a missing credential before starting a process', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const host = fakeHost().host;
    const earlier = turnInput();
    await expect(
      native.run(
        {
          ...earlier,
          messages: [
            earlier.messages[0]!,
            text('user', 'Before', 'u0'),
            text('assistant', 'Answer', 'a0'),
            earlier.messages[1]!,
          ],
        },
        host,
      ),
    ).rejects.toThrow('earlier conversation cannot be rebuilt');
    await expect(
      native.run(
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
      { name: 'native-runtime', credential: undefined, nativeRoot: '/fake/root', scratchRoot },
      fake.dependencies,
    );
    expect(unconfigured.validateConfig()).toBe(false);
    await expect(unconfigured.run(turnInput(), host)).rejects.toThrow(
      'no credential is configured',
    );
    expect(fake.queries).toEqual([]);
  });

  it('refuses parts on the system text or the prompt of a first turn before starting a process', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const input = turnInput();
    for (const index of [0, 1]) {
      const messages = input.messages.map((message, at) =>
        at === index ? withParts(message) : message,
      );
      await expect(native.run({ ...input, messages }, fakeHost().host)).rejects.toThrow(
        'the native runtime receives text messages only',
      );
    }
    expect(fake.queries).toEqual([]);
  });

  describe('resuming a conversation from its saved position', () => {
    const connectionId = '00000000-0000-4000-8000-000000000001';
    const resumable = () => {
      const userRoot = join(scratchRoot, 'user');
      mkdirSync(join(userRoot, 'sessions'), { recursive: true });
      const fake = fakeNativeRuntime({ frames: [], final: 'Done.' });
      const native = new NativeRuntimeProvider(
        {
          name: 'native-runtime',
          credential: 'synthetic-credential',
          credentialReference: ['synthetic-reference'],
          nativeRoot: '/fake/root',
          scratchRoot,
          restartStorage: { userRoot, sessions: join(userRoot, 'sessions') },
        },
        fake.dependencies,
      );
      created.push(native);
      return native;
    };
    const resumed = (last: TUniversalMessage): INativeRestartInput => {
      const input = turnInput({
        binding: {
          version: 1,
          sessionId: 'session',
          connectionId,
          revision: 1,
          actionFrontier: ['action_toolu_1'],
          frameIds: ['msg_1'],
        },
      });
      return {
        ...input,
        messages: [
          ...input.messages,
          attributedToolResult('toolu_1'),
          text('assistant', 'First.', 'a1'),
          last,
        ],
        checkpointNativeRestart: true,
        restartPosition: {
          nativeSessionId: 'native-session',
          nativeMessageId: 'native-message',
          nativeTranscriptDigest: 'digest',
        },
      };
    };

    it('admits a history holding a tool result with parts and goes on to verify the transcript', async () => {
      await expect(
        resumable().run(resumed(text('user', 'Next', 'u1')), fakeHost().host),
      ).rejects.toThrow('the private native transcript no longer matches the saved position');
    });

    it('still refuses a prompt with parts', async () => {
      await expect(
        resumable().run(resumed(withParts(text('user', 'Next', 'u1'))), fakeHost().host),
      ).rejects.toThrow('the native runtime receives text messages only');
    });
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
      expect(native.continuation).toBe('live-process');
      const one = await native.run(first, fakeHost().host);
      expect(one.content).toBe('First.');
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      const two = await native.run(second, fakeHost().host);
      expect(two).toMatchObject({ content: 'Second.', id: 'msg_4' });
      const third = continuing(second, {
        frameIds: ['msg_1', 'msg_3'],
        actionFrontier: ['action_toolu_1', 'action_toolu_2'],
        content: 'Last',
      });
      expect((await native.run(third, fakeHost().host)).content).toBe('Third.');
      expect(fake.queries).toHaveLength(1);
      expect(fake.launches).toHaveLength(1);
      expect(fake.userMessages).toEqual(['Do it', 'Next', 'Last']);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it('continues after a committed tool result with parts and sends only the new user text', async () => {
      const { provider: native, fake } = provider(script());
      await native.run(first, fakeHost().host);
      const valid = continuing(first, { ...afterFirst, content: 'Next' });
      const messages = [
        ...valid.messages.slice(0, -2),
        attributedToolResult('toolu_1'),
        ...valid.messages.slice(-2),
      ];
      expect((await native.run({ ...valid, messages }, fakeHost().host)).content).toBe('Second.');
      expect(fake.userMessages).toEqual(['Do it', 'Next']);
    });

    it('verifies the tool inventory again when the process reports it again', async () => {
      const { provider: native } = provider(script({ initEachTurn: true }));
      await native.run(first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      expect((await native.run(second, fakeHost().host)).content).toBe('Second.');
    });

    it('refuses a second turn while one is running without touching it', async () => {
      const { provider: native } = provider(script());
      await native.run(first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      const running = native.run(second, fakeHost().host);
      await expect(native.run(second, fakeHost().host)).rejects.toThrow('already running');
      expect((await running).content).toBe('Second.');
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
            messages: [
              { ...input.messages[0]!, content: 'Another prompt' },
              ...input.messages.slice(1),
            ],
          }),
        ],
        [
          'a changed previous prompt',
          'does not continue the previous prompt',
          (input) => ({
            messages: [input.messages[0]!, text('user', 'Edited', 'u'), ...input.messages.slice(2)],
          }),
        ],
        [
          'a user message between the prompts',
          'more than assistant and tool messages',
          (input) => ({
            messages: [
              ...input.messages.slice(0, -1),
              text('user', 'Extra', 'ux'),
              input.messages.at(-1)!,
            ],
          }),
        ],
        [
          'a history that ends with the assistant',
          'must end with the user message',
          (input) => ({ messages: input.messages.slice(0, -1) }),
        ],
        [
          'message parts',
          'text messages only',
          (input) => ({
            messages: [
              ...input.messages.slice(0, -1),
              {
                ...input.messages.at(-1)!,
                parts: [{ type: 'text', text: 'x' }],
              } as unknown as TUniversalMessage,
            ],
          }),
        ],
      ];

    it.each(mutations)(
      'refuses %s before any native input and closes the connection',
      async (_label, reason, mutate) => {
        const { provider: native, fake } = provider(script());
        await native.run(first, fakeHost().host);
        const valid = continuing(first, { ...afterFirst, content: 'Next' });
        await expect(native.run({ ...valid, ...mutate(valid) }, fakeHost().host)).rejects.toThrow(
          reason,
        );
        expect(fake.userMessages).toEqual(['Do it']);
        await terminated(fake);
        expect(readdirSync(scratchRoot)).toEqual([]);
        await expect(native.run(valid, fakeHost().host)).rejects.toThrow(
          'the native connection for this conversation has ended; start a new conversation',
        );
      },
    );

    it('refuses a changed tool set and can continue with the original tools on the same process', async () => {
      const { provider: native, fake } = provider(script());
      await native.run(first, fakeHost().host);
      const valid = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(
        native.run({ ...valid, tools: [{ ...ACT_TOOL, description: 'Changed' }] }, fakeHost().host),
      ).rejects.toThrow('restore the original tools to continue');
      expect(fake.userMessages).toEqual(['Do it']);
      await expect(native.run(valid, fakeHost().host)).resolves.toMatchObject({
        content: 'Second.',
      });
      expect(fake.userMessages).toEqual(['Do it', 'Next']);
      expect(fake.launches).toHaveLength(1);
      expect(fake.launches[0]?.terminate.aborted).toBe(false);
    });

    it('refuses a continuation of a connection the provider does not hold', async () => {
      const { provider: native, fake } = provider(script());
      const valid = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(native.run(valid, fakeHost().host)).rejects.toThrow('has ended');
      expect(fake.queries).toEqual([]);
    });

    it('kills the process of a failed turn and refuses to continue it', async () => {
      const { provider: native, fake } = provider(script());
      await native.run(first, fakeHost().host);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      const failure = new Error('host journal refused the frame');
      await expect(native.run(second, fakeHost({ fail: failure }).host)).rejects.toBe(failure);
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(readdirSync(scratchRoot)).toEqual([]);
      const third = continuing(second, {
        frameIds: ['msg_1', 'msg_3'],
        actionFrontier: ['action_toolu_1', 'action_toolu_2'],
        content: 'Again',
      });
      await expect(native.run(third, fakeHost().host)).rejects.toThrow('has ended');
    });

    it('does not leave a host abort after a finished turn to kill the process', async () => {
      const { provider: native, fake } = provider(script());
      const { host, abort } = fakeHost();
      await native.run(first, host);
      abort();
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      expect((await native.run(second, fakeHost().host)).content).toBe('Second.');
    });

    it('closes the connection when the host aborted before a continuation reached it', async () => {
      const { provider: native, fake } = provider(script());
      await native.run(first, fakeHost().host);
      const aborted = fakeHost();
      aborted.abort();
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(native.run(second, aborted.host)).rejects.toThrow('the host aborted the turn');
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(fake.userMessages).toEqual(['Do it']);
    });

    it('kills live processes when the host process exits, and stops listening once none is left', async () => {
      const baseline = process.listenerCount('exit');
      const { provider: native, fake } = provider(script());
      await native.run(first, fakeHost().host);
      expect(process.listenerCount('exit')).toBe(baseline + 1);
      const onExit = process.listeners('exit').at(-1) as () => void;
      onExit();
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(readdirSync(scratchRoot)).toEqual([]);
      expect(process.listenerCount('exit')).toBe(baseline);
    });

    it('closes the connection when the process sends a message between turns', async () => {
      const { provider: native, fake } = provider(
        script({ betweenTurns: () => ({ type: 'system', subtype: 'status' }) }),
      );
      await native.run(first, fakeHost().host);
      await terminated(fake);
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(native.run(second, fakeHost().host)).rejects.toThrow('has ended');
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
      await native.run(first, fakeHost().host);
      await terminated(fake);
      expect(await decision).toMatchObject({ behavior: 'deny', interrupt: true });
    });

    it('ends a connection whose process ends between turns', async () => {
      const { provider: native, fake } = provider({
        frames: [[call('toolu_1', 1)]],
        final: 'First.',
        later: [],
      });
      await native.run(first, fakeHost().host);
      // The stand-in ends its stream when asked for a turn it has no script for.
      const second = continuing(first, { ...afterFirst, content: 'Next' });
      await expect(native.run(second, fakeHost().host)).rejects.toThrow('the native process ended');
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
    });

    it('closes the previous connection of a session when it starts a new conversation', async () => {
      const { provider: native, fake } = provider(script());
      await native.run(first, fakeHost().host);
      const fresh = turnInput({ binding: { ...first.binding, connectionId: 'connection-2' } });
      await native.run(fresh, fakeHost().host);
      expect(fake.launches).toHaveLength(2);
      expect(fake.launches[0]!.terminate.aborted).toBe(true);
      expect(fake.launches[1]!.terminate.aborted).toBe(false);
      await expect(
        native.run(continuing(first, { ...afterFirst, content: 'Next' }), fakeHost().host),
      ).rejects.toThrow('has ended');
    });

    it('keeps at most four live processes and closes the least recently used idle one', async () => {
      const { provider: native, fake } = provider(script());
      const inputs = ['a', 'b', 'c', 'd', 'e'].map((name) =>
        turnInput({
          binding: { ...first.binding, sessionId: `session-${name}`, connectionId: `conn-${name}` },
        }),
      );
      for (const input of inputs.slice(0, 4)) await native.run(input, fakeHost().host);
      // Using the first again makes the second the least recently used.
      await native.run(continuing(inputs[0]!, { ...afterFirst, content: 'Next' }), fakeHost().host);
      await native.run(inputs[4]!, fakeHost().host);
      expect(fake.launches.map((launch) => launch.terminate.aborted)).toEqual([
        false,
        true,
        false,
        false,
        false,
      ]);
    });

    it('kills every process when the provider closes', async () => {
      const { provider: native, fake } = provider(script());
      for (const name of ['a', 'b'])
        await native.run(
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

  describe.skipIf(process.platform !== 'darwin')('the native process of a failed turn', () => {
    // A stand-in that runs until signalled: the SDK's close grace would stop it only after 2 s.
    // Built per test: a skipped block's body still runs where the stand-in does not exist.
    const launch = () => ({ executable: standInExecutable('/bin/sleep'), args: ['30'] });
    const AT_ONCE_MS = 1000;

    it('is killed at once when a cancelled turn is not stopped in time', async () => {
      const { host, abort } = fakeHost();
      const GRACE_MS = 50;
      let abortedAt = 0;
      const { provider: native, fake } = provider(
        {
          frames: [],
          final: '',
          launch: launch(),
          stop: {
            stall: [],
            onInterrupt: [],
            reached: () => {
              abortedAt = Date.now();
              abort();
            },
          },
        },
        GRACE_MS,
      );
      await expect(native.run(turnInput(), host)).rejects.toThrow(
        'did not stop the cancelled turn in time',
      );
      const exit = await fake.processes[0]!.exited;
      expect(exit.signal).toBe('SIGKILL');
      expect(exit.at - abortedAt).toBeLessThan(GRACE_MS + AT_ONCE_MS);
    });

    it('is killed at once when the provider latches a refusal', async () => {
      const { provider: native, fake } = provider({
        frames: [[call('toolu_1', 1), { id: 'toolu_2', name: 'Bash', input: { command: 'true' } }]],
        final: 'Done.',
        launch: launch(),
      });
      await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow('did not offer');
      const refusedAt = Date.now();
      const exit = await fake.processes[0]!.exited;
      expect(exit.signal).toBe('SIGKILL');
      expect(exit.at - refusedAt).toBeLessThan(AT_ONCE_MS);
    });
  });

  describe('a cancelled turn', () => {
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
    const cancelled = async (promise: Promise<unknown>): Promise<ManagedTurnInterruptedError> => {
      const error = await promise.then(
        () => undefined,
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(ManagedTurnInterruptedError);
      return error as ManagedTurnInterruptedError;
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
      const error = await cancelled(native.run(first, host));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(error.partial).toEqual({ id: 'msg_cut', content: 'Partial te' });
      expect(batches).toEqual([]);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
      expect(readdirSync(scratchRoot)).toHaveLength(1);
      const second = continuing(first, { frameIds: [], actionFrontier: [], content: 'Next' });
      await expect(native.run(second, fakeHost().host)).resolves.toMatchObject({
        content: 'Second.',
      });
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
      const { host, abort, events } = fakeHost();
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
      const error = await cancelled(native.run(first, host));
      expect(error.partial).toBeUndefined();
      expect(events).toEqual([{ kind: 'thinking-delta', frameId: 'msg_think', text: 'Weighing ' }]);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it('lets the host settle a held call after the stop, past the grace for the stop itself', async () => {
      const { host, abort, settled } = fakeHost({
        holdUntilAbort: { settle: 'reject', settleAfterMs: 200 },
      });
      const { provider: native, fake } = provider(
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
        50,
      );
      await cancelled(native.run(first, host));
      expect(settled).toEqual(['msg_1']);
      expect(fake.launches[0]!.terminate.aborted).toBe(false);
    });

    it.each([
      ['completes', 'resolve', ['msg_1'], ['action_toolu_1']],
      ['fails', 'reject', ['msg_1'], []],
    ] as const)(
      'waits for a held host call that %s, then continues on a binding that includes what the host settled',
      async (_label, settle, frameIds, actionFrontier) => {
        const { host, abort, settled } = fakeHost({
          holdUntilAbort: { settle, settleAfterMs: 30 },
        });
        const { provider: native, fake } = provider({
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
        });
        const error = await cancelled(native.run(first, host));
        // The error came only after the host settled the held call.
        expect(settled).toEqual(['msg_1']);
        expect(error.partial).toBeUndefined();
        expect(fake.launches[0]!.terminate.aborted).toBe(false);
        // The executable was told the call was stopped; the host's own record is what continues.
        expect(fake.toolResults).toEqual([]);
        const second = continuing(first, {
          frameIds: [...frameIds],
          actionFrontier: [...actionFrontier],
          content: 'Next',
        });
        await expect(native.run(second, fakeHost().host)).resolves.toMatchObject({
          content: 'Second.',
        });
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
      const error = await cancelled(native.run(first, host));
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
      const error = await cancelled(native.run(first, host));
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
      await cancelled(native.run(first, host));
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
        await expect(native.run(first, host)).rejects.toThrow(message);
        await terminated(fake);
        expect(readdirSync(scratchRoot)).toEqual([]);
      });

      it('an interrupt() that rejects', async () => {
        const { host, abort } = fakeHost();
        const { provider: native, fake } = provider({
          frames: [],
          final: '',
          stop: { stall: [], reached: abort, onInterrupt: [], interruptRejects: true },
        });
        await expect(native.run(first, host)).rejects.toThrow('could not interrupt');
        await terminated(fake);
      });

      it('no result within the grace period', async () => {
        const { host, abort } = fakeHost();
        const { provider: native, fake } = provider(
          { frames: [], final: '', stop: { stall: [], reached: abort, onInterrupt: [] } },
          50,
        );
        await expect(native.run(first, host)).rejects.toThrow(
          'did not stop the cancelled turn in time',
        );
        await terminated(fake);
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

            await expect(native.run(first, host)).rejects.toThrow(message);
            expect(fake.launches[0]?.terminate.aborted).toBe(true);
            expect(batches).toEqual([]);
            const next = continuing(first, { frameIds: [], actionFrontier: [], content: 'Next' });
            await expect(native.run(next, fakeHost().host)).rejects.toThrow(
              /connection.+has ended/u,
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
        await made.provider.run(first, fakeHost().host);
        const second = continuing(first, {
          frameIds: ['msg_1'],
          actionFrontier: ['action_toolu_1'],
          content: 'Next',
        });
        const error = await cancelled(made.provider.run(second, host));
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
        await expect(native.run(input, fakeHost().host)).resolves.toMatchObject({
          content: 'Third.',
        });
      });

      it('accepts a shorter prefix when the last frame was not journaled', async () => {
        const { provider: native, second, fake } = await cancelledSecond();
        const input = third(second, ['msg_1'], ['action_toolu_1', 'action_toolu_2']);
        await expect(native.run(input, fakeHost().host)).resolves.toMatchObject({
          content: 'Third.',
        });
        expect(fake.launches[0]!.terminate.aborted).toBe(false);
      });

      it.each([
        ['frames that are not a prefix', ['msg_1', 'msg_x'], ['action_toolu_1', 'action_toolu_2']],
        ['fewer frames than were committed before', [], ['action_toolu_1', 'action_toolu_2']],
        ['a delivered action missing', ['msg_1', 'msg_3'], ['action_toolu_1']],
      ])('refuses %s and closes the connection', async (_label, frameIds, actions) => {
        const { provider: native, second, fake } = await cancelledSecond();
        await expect(native.run(third(second, frameIds, actions), fakeHost().host)).rejects.toThrow(
          'differs from what the native connection saw',
        );
        await terminated(fake);
      });
    });
  });

  it('refuses host tool names that cannot map one to one', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const twins = [ACT_TOOL, { ...ACT_TOOL, name: 'act.' }, { ...ACT_TOOL, name: 'act_' }];
    await expect(native.run(turnInput({ tools: twins }), fakeHost().host)).rejects.toThrow(
      'map to one native name',
    );
    expect(fake.queries).toEqual([]);
  });
});
