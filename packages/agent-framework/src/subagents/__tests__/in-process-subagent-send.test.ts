/**
 * An in-process job takes follow-up input and shows its own turns (live follow).
 *
 * A job a surface follows is steered with `send`: the prompt runs as the job's next turn, after the
 * turn in flight, and the job ends only once every turn it accepted has run — so what the job
 * accepted is never dropped, and what arrives after it ended is refused, never lost silently. Its
 * log is the job's own conversation, which a surface that scrolls back reads while the job runs.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeForkedSessionRecord } from '../../interactive/interactive-session-fork-record.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { createInProcessSubagentRunner } from '../in-process-subagent-runner.js';
import { InProcessJobLog } from '../in-process-job-log.js';

import type { IResolvedConfig } from '../../config/config-types.js';
import type { IAIProvider, ITerminalOutput, TUniversalMessage } from '@robota-sdk/agent-core';
import type { ISubagentJobStart, TBackgroundTaskRunnerEvent } from '@robota-sdk/agent-executor';

const testHost = createTestFrameworkHost();

const NOOP_TERMINAL: ITerminalOutput = {
  write: () => {},
  writeLine: () => {},
  writeMarkdown: () => {},
  writeError: () => {},
  prompt: () => Promise.resolve(''),
  select: () => Promise.resolve(0),
  spinner: () => ({ stop: () => {}, update: () => {} }),
};

const CONFIG = {
  provider: { name: 'gated-test-provider', model: 'gated-model' },
  permissions: { allow: [], deny: [] },
  defaultTrustLevel: 'moderate',
  currentProvider: 'gated',
  env: {},
} as unknown as IResolvedConfig;

/** A provider whose every reply waits for the test to let it go, and that records what it was asked. */
function gatedProvider(): {
  provider: IAIProvider;
  /** The request texts, in order: the last user message of each call. */
  asked: string[];
  /** Lets the oldest waiting reply go with `answer`; resolves once that call has been answered. */
  answer: (answer: string) => Promise<void>;
  /** Lets the oldest waiting reply go at once, in this tick. */
  answerNow: (answer: string) => void;
  /** Resolves once a call waits for its answer: at once when one does, else as the next arrives. */
  parked: () => Promise<void>;
} {
  const asked: string[] = [];
  const pending: Array<(text: string) => void> = [];
  const announced: Array<() => void> = [];
  const parked = (): Promise<void> =>
    pending.length > 0
      ? Promise.resolve()
      : new Promise((resolve) => {
          announced.push(resolve);
        });
  const answerNow = (text: string): void => {
    const resolve = pending.shift();
    if (resolve === undefined) throw new Error('no reply is waiting');
    resolve(text);
  };
  const provider = {
    name: 'gated-test-provider',
    version: 'test',
    async chat(
      messages: TUniversalMessage[],
      options?: { onTextDelta?: (delta: string) => void },
    ): Promise<TUniversalMessage> {
      const last = [...messages].reverse().find((message) => message.role === 'user');
      asked.push(typeof last?.content === 'string' ? last.content : '');
      const text = await new Promise<string>((resolve) => {
        pending.push(resolve);
        for (const announce of announced.splice(0)) announce();
      });
      options?.onTextDelta?.(text);
      return {
        id: `gated-${asked.length}`,
        role: 'assistant',
        content: text,
        state: 'complete',
        timestamp: new Date(),
      };
    },
    async generateResponse() {
      return { content: 'unused' };
    },
    // The window the compaction test plans against; every other model is stated by nobody.
    modelLimits: (model: string) =>
      model === 'fork-log-compact-test' ? { contextWindow: 2000, maxOutput: 100 } : undefined,
    supportsTools: () => true,
    validateConfig: () => true,
  } as unknown as IAIProvider;
  return {
    provider,
    asked,
    answer: async (text) => {
      await parked();
      answerNow(text);
    },
    answerNow,
    parked,
  };
}

function job(
  cwd: string,
  options: { resumeSessionId?: string; emit?: (event: TBackgroundTaskRunnerEvent) => void } = {},
): ISubagentJobStart {
  return {
    taskId: 'agent_job',
    request: {
      agentType: 'general-purpose',
      label: 'job',
      mode: 'background',
      parentSessionId: 'session_parent',
      depth: 1,
      cwd,
      prompt: 'start the work',
      permissionPolicy: 'inherit-allowlist',
      ...(options.resumeSessionId === undefined
        ? {}
        : { resumeSessionId: options.resumeSessionId }),
    },
    ...(options.emit === undefined ? {} : { emit: options.emit }),
  };
}

describe('an in-process job that takes follow-up input', () => {
  let cwd: string;
  let gated: ReturnType<typeof gatedProvider>;

  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'framework-job-send-')));
    gated = gatedProvider();
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  function runner(store?: NodeSessionStore, model?: string) {
    return createInProcessSubagentRunner({
      host: testHost,
      config: CONFIG,
      model: model ?? 'gated-model',
      context: { agentsMd: '', projectNotesMd: '' },
      tools: [],
      terminal: NOOP_TERMINAL,
      provider: gated.provider,
      ...(store === undefined ? {} : { resumeSessionStore: store }),
    });
  }

  it('runs a prompt sent mid-turn as the next turn, and its answer is the job’s result', async () => {
    const events: TBackgroundTaskRunnerEvent[] = [];
    const handle = runner().start(job(cwd, { emit: (event) => events.push(event) }));
    await gated.parked();

    await handle.send('also do the other thing');
    expect(gated.asked).toEqual(['start the work']);

    await gated.answer('first answer');
    await gated.answer('second answer');
    const result = await handle.result;

    expect(gated.asked).toEqual(['start the work', 'also do the other thing']);
    expect(result.output).toBe('second answer');
    // The follow-up turn is as visible as the first: a surface following the job sees both.
    const deltas = events.flatMap((event) =>
      event.type === 'background_task_text_delta' ? [event.delta] : [],
    );
    expect(deltas).toEqual(['first answer', 'second answer']);
  });

  it('runs every prompt it accepted, in the order they came', async () => {
    const handle = runner().start(job(cwd));
    await gated.parked();

    await handle.send('second');
    await handle.send('third');
    await gated.answer('a1');
    await gated.answer('a2');
    await gated.answer('a3');
    const result = await handle.result;

    expect(gated.asked).toEqual(['start the work', 'second', 'third']);
    expect(result.output).toBe('a3');
  });

  it('accepts a prompt sent in the same tick the last turn is answered, and runs it', async () => {
    const handle = runner().start(job(cwd));
    await gated.parked();

    gated.answerNow('first');
    await handle.send('just in time');
    await gated.answer('second');
    const result = await handle.result;

    expect(gated.asked).toEqual(['start the work', 'just in time']);
    expect(result.output).toBe('second');
  });

  it('refuses a prompt sent after the job ended, instead of dropping it', async () => {
    const handle = runner().start(job(cwd));
    await gated.answer('done');
    await handle.result;

    await expect(handle.send('too late')).rejects.toThrow('has ended');
    expect(gated.asked).toEqual(['start the work']);
  });

  it('drops the queue on cancel and refuses what comes after', async () => {
    const handle = runner().start(job(cwd));
    await gated.parked();
    await handle.send('queued, never run');

    await handle.cancel('stop');
    await gated.answer('answer to the aborted turn');
    await handle.result.catch(() => undefined);

    expect(gated.asked).toEqual(['start the work']);
    await expect(handle.send('after the cancel')).rejects.toThrow('has ended');
  });

  describe('its log', () => {
    it('releases the additional log as the job ends even while its handle remains held', async () => {
      const clear = vi.spyOn(InProcessJobLog.prototype, 'clear');
      try {
        const handle = runner().start(job(cwd));
        await gated.parked();
        await gated.answer('finished');
        await handle.result;
        expect(clear).toHaveBeenCalledOnce();
        await expect(handle.readLog?.()).rejects.toThrow('has ended');
      } finally {
        clear.mockRestore();
      }
    });
    it('exposes completed tool rounds while a later model round is still running', async () => {
      const scripted = createScriptedProvider([
        { toolCalls: [{ name: 'Probe', args: { value: 'hello' } }] },
        { text: 'finished' },
      ]).provider;
      let markSecondStarted!: () => void;
      const secondStarted = new Promise<void>((resolve) => {
        markSecondStarted = resolve;
      });
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      const provider = {
        ...scripted,
        async chat(...args: Parameters<IAIProvider['chat']>) {
          calls++;
          if (calls === 2) {
            markSecondStarted();
            await pending;
          }
          return scripted.chat(...args);
        },
      };
      const probe = new FunctionTool(
        {
          name: 'Probe',
          description: 'Fixture',
          parameters: {
            type: 'object',
            properties: { value: { type: 'string' } },
            required: ['value'],
          },
        },
        async () => 'visible tool result',
      );
      const handle = createInProcessSubagentRunner({
        model: 'test-model',
        host: testHost,
        config: CONFIG,
        context: { agentsMd: '', projectNotesMd: '' },
        tools: [probe],
        terminal: NOOP_TERMINAL,
        provider,
        permissionMode: 'bypassPermissions',
      }).start({
        ...job(cwd),
        request: { ...job(cwd).request, permissionPolicy: 'preapproved', allowedTools: ['Probe'] },
      });
      await Promise.race([secondStarted, handle.result]);
      const page = await handle.readLog?.({ offset: 0 });
      expect(page?.lines.join('\n')).toContain('assistant tool call: Probe');
      expect(page?.lines.join('\n')).toContain('visible tool result');
      release();
      await handle.result;
    });
    it('retains job turns when a real inherited fork auto-compacts', async () => {
      const model = 'fork-log-compact-test';
      const sessions = join(cwd, 'sessions');
      mkdirSync(sessions, { mode: 0o700 });
      const store = new NodeSessionStore(sessions, { sealing: 'plain' });
      const inherited = Array.from({ length: 8 }, (_, index) => ({
        id: `old-${index}`,
        role: 'user' as const,
        content: `inherited-${index} ${'long text '.repeat(300)}`,
        timestamp: new Date(),
        state: 'complete' as const,
      }));
      const forkId = writeForkedSessionRecord({
        source: {
          getHistory: () => inherited,
          getSystemMessage: () => 'parent prompt',
          getSystemPromptManifest: () => undefined,
          getToolSchemas: () => [],
        },
        fullHistory: () => [],
        sessionStore: store,
        requestedName: undefined,
        sourceName: 'parent',
        sourceId: 'session_parent',
        cwd,
      }).sessionId;
      const handle = runner(store, model).start(job(cwd, { resumeSessionId: forkId }));
      await gated.parked();
      const duringCompact = await handle.readLog?.({ offset: 0 });
      expect(duringCompact?.lines.join('\n')).toContain('user: start the work');
      expect(duringCompact?.lines.join('\n')).not.toContain('inherited-');
      await gated.answer('COMPACTION SUMMARY');
      await gated.parked();
      const page = await handle.readLog?.({ offset: 0 });
      expect(page?.lines.join('\n')).toContain('user: start the work');
      expect(page?.lines.join('\n')).not.toContain('COMPACTION SUMMARY');
      expect(page?.lines.join('\n')).not.toContain('inherited-');
      await handle.send('follow-up');
      await gated.answer('job answer '.repeat(2000));
      await gated.parked();
      await gated.answer('SECOND COMPACTION SUMMARY');
      await gated.parked();
      const after = await handle.readLog?.({ offset: 0 });
      const rendered = after?.lines.join('\n') ?? '';
      expect(rendered).toContain('user: start the work');
      expect(rendered).toContain('assistant: job answer');
      expect(rendered).toContain('user: follow-up');
      expect(rendered).not.toContain('COMPACTION SUMMARY');
      expect(rendered).not.toContain('inherited-');
      await gated.answer('follow-up answer');
      await handle.result;
    });
    it('is the job’s own turns, paged by message, while the job runs', async () => {
      const handle = runner().start(job(cwd));
      await gated.parked();
      const initial = await handle.readLog?.({ offset: 0 });
      expect(initial?.lines).toEqual(['user: start the work']);
      expect(initial?.nextCursor).toBeUndefined();
      await handle.send('and then this');
      await gated.answer('did the first part');
      await gated.parked();

      const page = await handle.readLog?.();

      expect(page?.lines).toEqual([
        'user: start the work',
        'assistant: did the first part',
        'user: and then this',
      ]);
      expect(page?.nextCursor).toBeUndefined();
      expect((await handle.readLog?.({ offset: 0 }))?.lines).toEqual(page?.lines);
      const second = await handle.readLog?.({ offset: 2 });
      expect(second?.lines).toEqual(['user: and then this']);
      await gated.answer('did the rest');
      await handle.result;
    });

    it('leaves out the conversation a fork inherited, and refuses once the job ended, naming the way on', async () => {
      const sessions = join(cwd, 'sessions');
      mkdirSync(sessions, { mode: 0o700 });
      const store = new NodeSessionStore(sessions, { sealing: 'plain' });
      const forkId = writeForkedSessionRecord({
        source: {
          getHistory: () =>
            [
              {
                id: 'm1',
                role: 'user',
                content: 'INHERITED-from-the-parent',
                timestamp: new Date('2026-11-01T00:00:00.000Z'),
                state: 'complete',
              },
            ] as TUniversalMessage[],
          getSystemMessage: () => 'the parent prompt',
          getSystemPromptManifest: () => undefined,
          getToolSchemas: () => [],
        },
        fullHistory: () => [],
        sessionStore: store,
        requestedName: undefined,
        sourceName: 'parent',
        sourceId: 'session_parent',
        cwd,
      }).sessionId;
      const handle = runner(store).start(job(cwd, { resumeSessionId: forkId }));
      await gated.parked();

      const running = await handle.readLog?.();
      expect(running?.lines).toEqual(['user: start the work']);

      await gated.answer('the fork answers');
      await handle.result;
      await expect(handle.readLog?.()).rejects.toThrow(
        'has ended; its conversation is saved with the forked session',
      );
    });
  });
});
