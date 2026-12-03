import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import type {
  IExecutionResult,
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  TSessionLoadOutcome,
} from '@robota-sdk/agent-interface/session';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { expect, it } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';

const answer = 'The synthetic turn finished.';

function hasAnswer(record: IInteractiveSessionRecord | undefined): boolean {
  return (
    record?.messages.some(
      (message) => message.role === 'assistant' && message.content === answer,
    ) ?? false
  );
}

function hasObservation(record: IInteractiveSessionRecord | undefined): boolean {
  return record?.history?.some((entry) => entry.type === 'usage-observation') ?? false;
}

async function fixture({
  refuseSave,
  failProvider = false,
}: {
  refuseSave?: 'all' | 'projection';
  failProvider?: boolean;
} = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-drain-order-'));
  const records = new Map<string, IInteractiveSessionRecord>();
  const trace: string[] = [];
  const store: IInteractiveSessionStore = withHoldReadClaim({
    load(id: string): TSessionLoadOutcome {
      const record = records.get(id);
      return record ? { status: 'valid', record: structuredClone(record) } : { status: 'missing' };
    },
    save(record: IInteractiveSessionRecord) {
      const terminal = hasAnswer(record);
      const phase = hasObservation(record) ? 'projection' : 'conversation';
      if (terminal) {
        trace.push(`${phase} save attempted`);
        if (refuseSave === 'all' || refuseSave === phase) {
          throw new Error(`Fixture store rejected the ${phase} write`);
        }
      }
      records.set(record.id, structuredClone(record));
      if (terminal) trace.push(`${phase} record committed`);
    },
    list: () => [],
    delete(id: string) {
      records.delete(id);
    },
  });
  const scripted = createScriptedProvider(failProvider ? [] : [{ text: answer }]);
  const session = new InteractiveSession({
    host: createTestFrameworkHost(),
    cwd,
    sessionStore: store,
    provider: scripted.provider,
    bare: true,
  });
  await session.whenInitialized();
  const id = session.getSession().getSessionId();
  return {
    session,
    trace,
    read() {
      const outcome = store.load(id);
      expect(outcome.status).toBe('valid');
      return outcome.status === 'valid' ? outcome.record : undefined;
    },
    async close() {
      try {
        await session.shutdown();
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

it('has the answer at complete and persists the remaining projection after a surface detaches', async () => {
  const context = await fixture();
  const { session, trace, read } = context;
  try {
    const onComplete = (result: IExecutionResult): void => {
      expect(result.response).toBe(answer);
      const committed = read();
      trace.push(`complete saw stored answer: ${hasAnswer(committed)}`);
      trace.push(`complete saw stored observation: ${hasObservation(committed)}`);
      expect(session.getFullHistory().some((entry) => entry.type === 'usage-observation')).toBe(
        true,
      );
      session.off('complete', onComplete);
      trace.push('surface detached');
    };
    session.on('complete', onComplete);
    const turn = await session.submit('Finish the synthetic turn.');
    await expect(turn.completed).resolves.toMatchObject({ response: answer });
    expect(trace.slice(0, 7)).toEqual([
      'conversation save attempted',
      'conversation record committed',
      'complete saw stored answer: true',
      'complete saw stored observation: false',
      'surface detached',
      'projection save attempted',
      'projection record committed',
    ]);
    expect(hasAnswer(read())).toBe(true);
    expect(hasObservation(read())).toBe(true);
  } finally {
    await context.close();
  }
});

it('does not claim success when the required conversation checkpoint throws', async () => {
  const context = await fixture({ refuseSave: 'all' });
  const { session, trace, read } = context;
  const errors: string[] = [];
  try {
    session.on('complete', (result) => trace.push(`complete: ${result.response}`));
    session.on('error', (error) => errors.push(error.message));
    const turn = await session.submit('Finish even with the synthetic store refusal.');
    await expect(turn.completed).rejects.toThrow(/fixture store rejected the conversation write/i);
    expect(trace).toContain('conversation save attempted');
    expect(trace).not.toContain('conversation record committed');
    expect(trace).not.toContain(`complete: ${answer}`);
    expect(hasAnswer(read())).toBe(false);
    expect(errors.join('\n')).toMatch(/fixture store rejected the conversation write/i);
  } finally {
    await context.close();
  }
});

it('characterizes a failed post-terminal projection while the response remains readable', async () => {
  const context = await fixture({ refuseSave: 'projection' });
  const { session, trace, read } = context;
  try {
    session.on('complete', (result) => trace.push(`complete: ${result.response}`));
    const turn = await session.submit('Finish while the synthetic projection store refuses.');
    await expect(turn.completed).resolves.toMatchObject({ response: answer });
    expect(trace.slice(0, 4)).toEqual([
      'conversation save attempted',
      'conversation record committed',
      `complete: ${answer}`,
      'projection save attempted',
    ]);
    expect(trace).not.toContain('projection record committed');
    expect(hasAnswer(read())).toBe(true);
    expect(hasObservation(read())).toBe(false);
  } finally {
    await context.close();
  }
});

it('a provider failure rejects the handle without a successful terminal event', async () => {
  const context = await fixture({ failProvider: true });
  const { session, trace, read } = context;
  const errors: string[] = [];
  try {
    session.on('complete', () => trace.push('complete'));
    session.on('error', (error) => errors.push(error.message));
    const turn = await session.submit('Ask an exhausted synthetic provider.');
    await expect(turn.completed).rejects.toThrow(/script exhausted/i);
    expect(trace).toEqual([]);
    expect(hasAnswer(read())).toBe(false);
    expect(errors.join('\n')).toMatch(/script exhausted/i);
  } finally {
    await context.close();
  }
});
