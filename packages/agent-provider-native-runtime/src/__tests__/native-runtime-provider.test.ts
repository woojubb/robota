import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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

beforeEach(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'native-provider-test-'));
});

afterEach(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

function provider(script: IFakeScript) {
  const fake = fakeNativeRuntime(script);
  return {
    fake,
    provider: new NativeRuntimeProvider(
      {
        name: 'native-runtime',
        credential: 'synthetic-credential',
        nativeRoot: '/fake/root',
        scratchRoot,
      },
      fake.dependencies,
    ),
  };
}

const call = (id: string, value: number, extra: object = {}) => ({
  id,
  name: 'mcp__host__act',
  input: { value },
  ...extra,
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
    expect(readdirSync(scratchRoot)).toEqual([]);
    // A completed turn leaves the native process to the SDK's clean shutdown.
    expect(fake.launches[0]!.terminate.aborted).toBe(false);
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
    await expect(native.run(turnInput(), fakeHost().host)).rejects.toThrow(
      'ended before receiving the host result for toolu_2',
    );
  });

  it('refuses continuation, earlier conversation and a missing credential before starting a process', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const host = fakeHost().host;
    await expect(
      native.run(
        turnInput({
          binding: {
            version: 1,
            sessionId: 's',
            connectionId: 'c',
            revision: 1,
            actionFrontier: ['a'],
            frameIds: [],
          },
        }),
        host,
      ),
    ).rejects.toThrow('continuing a native connection is not qualified');
    const earlier = turnInput();
    await expect(
      native.run(
        {
          ...earlier,
          messages: [
            earlier.messages[0]!,
            { id: 'u0', role: 'user', content: 'Before', timestamp: new Date(), state: 'complete' },
            {
              id: 'a0',
              role: 'assistant',
              content: 'Answer',
              timestamp: new Date(),
              state: 'complete',
            },
            earlier.messages[1]!,
          ],
        },
        host,
      ),
    ).rejects.toThrow('continuing an earlier conversation is not qualified');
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

  describe.skipIf(process.platform !== 'darwin')('the native process of a failed turn', () => {
    // A stand-in that runs until signalled: the SDK's close grace would stop it only after 2 s.
    // Built per test: a skipped block's body still runs where the stand-in does not exist.
    const launch = () => ({ executable: standInExecutable('/bin/sleep'), args: ['30'] });
    const AT_ONCE_MS = 1000;

    it('is killed at once when the host aborts the turn', async () => {
      const { host, abort } = fakeHost();
      let abortedAt = 0;
      const { provider: native, fake } = provider({
        frames: [[call('toolu_1', 1)]],
        final: 'Done.',
        launch: launch(),
        beforeMessageStop: () => {
          abortedAt = Date.now();
          abort();
        },
      });
      await expect(native.run(turnInput(), host)).rejects.toThrow('the host aborted the turn');
      const exit = await fake.processes[0]!.exited;
      expect(exit.signal).toBe('SIGKILL');
      expect(exit.at - abortedAt).toBeLessThan(AT_ONCE_MS);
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

  it('refuses host tool names that cannot map one to one', async () => {
    const { provider: native, fake } = provider({ frames: [], final: 'Done.' });
    const twins = [ACT_TOOL, { ...ACT_TOOL, name: 'act.' }, { ...ACT_TOOL, name: 'act_' }];
    await expect(native.run(turnInput({ tools: twins }), fakeHost().host)).rejects.toThrow(
      'map to one native name',
    );
    expect(fake.queries).toEqual([]);
  });
});
