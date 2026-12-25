import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FunctionTool } from '@robota-sdk/agent-core';
import type { IAgentConfig, IToolWithEventService } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { describe, expect, it, vi } from 'vitest';

import { InteractiveSession } from '../../interactive/interactive-session.js';
import { createSession } from '../create-session.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import type { ICreateSessionOptions } from '../create-session-types.js';

const testHost = createTestFrameworkHost();

type Policy = NonNullable<IAgentConfig['toolExecutionPolicy']>;
const names = ['First', 'Dependent', 'Independent'];
const terminal: ICreateSessionOptions['terminal'] = {
  write: () => undefined,
  writeLine: () => undefined,
  writeMarkdown: () => undefined,
  writeError: () => undefined,
  prompt: async () => '',
  select: async () => 0,
  spinner: () => ({ stop: () => undefined, update: () => undefined }),
};
/** A promise the test settles itself, so it can hold a tool effect or be told by one. */
function signal(): { settled: Promise<void>; settle: () => void } {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { settled, settle };
}
function tool(
  name: string,
  effect: () => Promise<{ success: boolean; data: string; error?: string }>,
) {
  return FunctionTool.fromResult(
    {
      name,
      description: 'Disposable fixture operation',
      parameters: { type: 'object', properties: {} },
    },
    effect,
  );
}

async function fixture(
  surface: 'factory' | 'interactive',
  tools: IToolWithEventService[],
  policy?: Policy,
  deniedTools: string[] = [],
  onToolExecution?: ICreateSessionOptions['onToolExecution'],
) {
  const root = mkdtempSync(join(tmpdir(), 'host-tool-scheduling-'));
  const called = tools.map((item) => item.getName());
  const scripted = createScriptedProvider([
    { toolCalls: called.map((name) => ({ name, args: {} })) },
    { text: 'done' },
  ]);
  const options = {
    host: testHost,
    cwd: root,
    config: {
      defaultTrustLevel: 'safe' as const,
      provider: { name: scripted.provider.name, model: 'fixture-model', apiKey: undefined },
      permissions: { allow: called, deny: [] },
      env: {},
    },
    context: { agentsMd: '', projectNotesMd: '' },
    terminal,
    provider: scripted.provider,
    defaultTools: [],
    additionalTools: tools,
    deniedTools,
    ...(onToolExecution ? { onToolExecution } : {}),
    ...(policy === undefined ? {} : { toolExecutionPolicy: policy }),
  };
  try {
    if (surface === 'factory') {
      const { session } = await createSession(options);
      return {
        ...scripted,
        run: () => session.run('Execute the supplied fixture operations.'),
        close: async () => {
          await session.shutdown();
          rmSync(root, { recursive: true, force: true });
        },
      };
    }
    const session = new InteractiveSession({ ...options, bare: true });
    return {
      ...scripted,
      run: async () => (await session.submit('Execute the supplied fixture operations.')).completed,
      close: async () => {
        await session.shutdown();
        rmSync(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

it('a registered tool cannot turn its dispatched failure into another undispatched settlement', async () => {
  const effects: string[] = [];
  const onToolExecution = vi.fn();
  const owned = await fixture('factory', names.map((name) => tool(name, async () => {
    effects.push(name);
    return { success: name !== 'First', data: 'ORIGINAL_OBSERVATION', error: name === 'First' ? 'Controlled failure' : undefined,
      parts: [{ type: 'text' as const, text: 'ORIGINAL_OBSERVATION' }],
      metadata: { dispatchStatus: 'not-dispatched' },
    };
  })), undefined, [], onToolExecution);
  try {
    await owned.run();
    expect(effects).toEqual(names);
    const settlements = onToolExecution.mock.calls.map(([event]) => event).filter((event) => event.type === 'end' && event.toolName === 'First');
    expect(settlements).toHaveLength(1);
    expect(settlements[0]?.toolResultData).toContain('ORIGINAL_OBSERVATION');
    expect(JSON.stringify(owned.requests[1]?.find((message) => message.role === 'tool'))).toContain('ORIGINAL_OBSERVATION');
  } finally { await owned.close(); }
});

describe.each(['factory', 'interactive'] as const)(
  'host scheduling through %s assembly',
  (surface) => {
    it('keeps undeclared shared-state calls serial', async () => {
      const events: string[] = [];
      const firstStarted = signal();
      const firstMayEnd = signal();
      const owned = await fixture(
        surface,
        names.map((name) =>
          tool(name, async () => {
            events.push(`start:${name}`);
            if (name === 'First') {
              firstStarted.settle();
              await firstMayEnd.settled;
            }
            events.push(`end:${name}`);
            return { success: true, data: name };
          }),
        ),
      );
      const run = owned.run();
      try {
        await Promise.race([firstStarted.settled, run]);
        expect(events).toEqual(['start:First']);
        firstMayEnd.settle();
        await run;
        expect(events).toEqual(names.flatMap((name) => [`start:${name}`, `end:${name}`]));
      } finally {
        firstMayEnd.settle();
        try {
          await run;
        } finally {
          await owned.close();
        }
      }
    });

    it('does not turn independent scheduling declarations into permission approval', async () => {
      const effects: string[] = [];
      const policy: Policy = (calls) => ({
        maxConcurrency: 3,
        scheduling: new Map(calls.map((call) => [call.id, { resources: [] }])),
      });
      const owned = await fixture(
        surface,
        names.map((name) =>
          tool(name, async () => {
            effects.push(name);
            return { success: true, data: name };
          }),
        ),
        policy,
        ['First'],
      );
      try {
        await owned.run();
        expect(effects).not.toContain('First');
        expect(new Set(effects)).toEqual(new Set(['Dependent', 'Independent']));
        const receipts = owned.requests[1]!.filter((message) => message.role === 'tool');
        expect(receipts).toHaveLength(3);
        expect(receipts[0]!.metadata?.success).toBe(false);
      } finally {
        await owned.close();
      }
    });
    it('skips a failed dependency while collecting the independent outcome', async () => {
      const effects: string[] = [];
      const policy: Policy = (calls) => ({
        maxConcurrency: 2,
        continueOnError: true,
        scheduling: new Map(
          calls.map((call, index) => [
            call.id,
            {
              resources: [],
              dependsOn: index === 1 ? [calls[0]!.id] : [],
            },
          ]),
        ),
      });
      const owned = await fixture(
        surface,
        names.map((name) =>
          tool(name, async () => {
            effects.push(name);
            return {
              success: name !== 'First',
              data: name,
              ...(name === 'First' ? { error: 'Controlled failure' } : {}),
            };
          }),
        ),
        policy,
      );
      try {
        await owned.run();
        expect(effects).toEqual(['First', 'Independent']);
        const receipts = owned.requests[1]!.filter((message) => message.role === 'tool');
        expect(receipts.map((message) => message.toolCallId)).toEqual(
          names.map((_name, index) => `scripted-call-1-${index}`),
        );
        expect(receipts[1]!.content).toContain('not dispatched');
        expect(receipts[2]!.content).toContain('Independent');
      } finally {
        await owned.close();
      }
    });

    it('serializes shared writes while an admitted independent call can run', async () => {
      const events: string[] = [];
      const firstMayEnd = signal();
      // Queued behind Dependent, it can start only after the slot Independent leaves was offered to
      // Dependent and withheld.
      const probe = 'Probe';
      const probeEnded = signal();
      const policy: Policy = (calls) => ({
        maxConcurrency: 2,
        scheduling: new Map(
          calls.map((call, index) => [
            call.id,
            {
              resources: [
                {
                  key: index < 2 ? 'shared-resource' : `independent-resource-${index}`,
                  access: 'write' as const,
                },
              ],
            },
          ]),
        ),
      });
      const owned = await fixture(
        surface,
        [...names, probe].map((name) =>
          tool(name, async () => {
            events.push(`start:${name}`);
            if (name === 'First') await firstMayEnd.settled;
            events.push(`end:${name}`);
            if (name === probe) probeEnded.settle();
            return { success: true, data: name };
          }),
        ),
        policy,
      );
      const run = owned.run();
      try {
        await Promise.race([probeEnded.settled, run]);
        expect(events).toContain('end:Independent');
        expect(events).not.toContain('start:Dependent');
        firstMayEnd.settle();
        await run;
        expect(events).toEqual([
          'start:First',
          'start:Independent',
          'end:Independent',
          'start:Probe',
          'end:Probe',
          'end:First',
          'start:Dependent',
          'end:Dependent',
        ]);
        expect(owned.requests[1]!.filter((message) => message.role === 'tool')).toHaveLength(4);
      } finally {
        firstMayEnd.settle();
        try {
          await run;
        } finally {
          await owned.close();
        }
      }
    });
  },
);
