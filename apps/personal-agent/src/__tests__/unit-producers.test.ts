/**
 * The rest of what a managed unit gates, in a running agent against a scripted model: chat turns,
 * the API's mutating requests, the digest tick, the debts a forget leaves, the checkpoint of the
 * chats and the process-wide wiring `main` composes. A unit that was never asked to be managed behaves
 * as before, which every other test in this folder shows by running without a gate.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuestionDelivery } from '@robota-sdk/agent-product/personal';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createConversationForgetting } from '../conversation-forgetting.js';
import { main } from '../main.js';
import { createOwedRedactions, withOwedRedactions } from '../owed-redactions.js';
import { createSideChatBook } from '../side-chats.js';
import { UNIT_PAUSED_MESSAGE } from '../unit-activity.js';
import { createFixtureWebRoot, loginClient, startHarness } from './harness.js';
import { testUnit } from './unit-kit.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-framework';
import type { IHarness } from './harness.js';

let harness: IHarness | undefined;
const scratchDirs: string[] = [];
/** Lets the work a fake clock cannot advance finish: file reads and the promises chained on them. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

afterEach(async () => {
  await harness?.close();
  harness = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('chat turns of a paused unit', () => {
  it('are refused before any model work starts, and run normally after a resume, holding one permit each', async () => {
    const unit = testUnit();
    harness = await startHarness({ activity: unit.activity });
    harness.model.script({ text: 'Hello there' });
    unit.activity.quiesce('op-1', 60_000);

    await expect(harness.local.primary.submit('hello')).rejects.toThrow(/paused for maintenance/iu);
    const over = await harness.submit('hello over the script API');
    expect(over.events.map((event) => event.event)).toEqual(['error']);
    expect(harness.model.requests).toHaveLength(0);

    unit.activity.resume('op-1');
    const done = await harness.submit('hello again');
    expect(done.status).toBe(200);
    expect(done.text).toContain('Hello there');
    await vi.waitFor(() => expect(unit.activity.stats().permits).toBe(0));
    expect(unit.activity.stats().doubleReleases).toBe(0);
    expect(await unit.activity.idle()).toBe(true);
  });
});

describe('the API of a paused unit', () => {
  it('refuses a request that changes something and serves the reads, health among them', async () => {
    const unit = testUnit();
    harness = await startHarness({
      gui: true,
      webRoot: createFixtureWebRoot(),
      activity: unit.activity,
    });
    const api = await loginClient(harness);
    unit.activity.quiesce('op-1', 60_000);

    const refused = await api.send('POST', 'goals', {
      title: 'Water',
      instructions: 'Water the plants.',
    });
    expect(refused.status).toBe(503);
    expect(refused.body).toEqual({ error: UNIT_PAUSED_MESSAGE });
    expect((await api.send('GET', 'goals')).body).toEqual({ goals: [] });
    expect((await api.send('GET', 'settings')).status).toBe(200);
    expect((await fetch(harness.local.gui!.url)).status).toBeLessThan(500);

    unit.activity.resume('op-1');
    expect(
      (await api.send('POST', 'goals', { title: 'Water', instructions: 'Water the plants.' }))
        .status,
    ).toBe(200);
  });

  it('holds a permit for a request that changes something for as long as it is answering', async () => {
    const unit = testUnit();
    harness = await startHarness({
      gui: true,
      webRoot: createFixtureWebRoot(),
      activity: unit.activity,
    });
    const api = await loginClient(harness);
    const goals = harness.capabilities.goals;
    const create = goals.create.bind(goals);
    const during: number[] = [];
    vi.spyOn(goals, 'create').mockImplementation(async (input) => {
      during.push(unit.activity.stats().permits);
      return create(input);
    });
    expect(
      (await api.send('POST', 'goals', { title: 'Water', instructions: 'Water the plants.' }))
        .status,
    ).toBe(200);
    expect(during).toEqual([1]);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
  });

  it('still lets the person approve or deny, which is how a parked turn ends, and counts it while it answers', async () => {
    const unit = testUnit();
    harness = await startHarness({
      gui: true,
      webRoot: createFixtureWebRoot(),
      activity: unit.activity,
    });
    const api = await loginClient(harness);
    unit.activity.quiesce('op-1', 60_000);
    // Nothing is waiting under this id: the request is answered by the runner, not refused by the unit.
    const answer = await api.send('POST', 'feed/nothing-here/approve');
    expect(answer.status).not.toBe(503);
    expect(await unit.activity.idle()).toBe(true);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
  });
});

describe('the digest tick of a paused unit', () => {
  it('does nothing while paused, and the digest is looked at again by the next tick after a resume', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const tick = vi.spyOn(QuestionDelivery.prototype, 'tick').mockResolvedValue(undefined as never);
    const unit = testUnit();
    unit.activity.quiesce('op-1', 60_000);
    harness = await startHarness({ activity: unit.activity, deliveryTickMs: 50 });
    // The tick that runs as the agent attaches was refused, and so is the next.
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(tick).not.toHaveBeenCalled();

    unit.activity.resume('op-1');
    vi.advanceTimersByTime(50);
    expect(tick).toHaveBeenCalledOnce();
    await flush();
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
  });

  it('holds a permit while it works', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let finish!: () => void;
    const held = new Promise<undefined>((resolve) => (finish = () => resolve(undefined)));
    vi.spyOn(QuestionDelivery.prototype, 'tick').mockReturnValue(held as never);
    const unit = testUnit();
    harness = await startHarness({ activity: unit.activity, deliveryTickMs: 50 });
    // Attached: the first tick is running.
    expect(unit.activity.stats().permits).toBeGreaterThan(0);
    expect(await unit.activity.idle()).toBe(false);
    finish();
    await flush();
    expect(unit.activity.stats().permits).toBe(0);
    expect(await unit.activity.idle()).toBe(true);
  });
});

describe('what a forget still owes', () => {
  it('counts as pending until the debt is paid, and its retry is never refused by a lease', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const stateDir = mkdtempSync(join(tmpdir(), 'unit-forget-'));
    scratchDirs.push(stateDir);
    const unit = testUnit();
    const forgetting = createConversationForgetting({
      stateDir,
      sideChats: createSideChatBook(join(stateDir, 'side-chats')),
      activity: unit.activity,
    });
    let running = true;
    const session = {
      sessionId: 'chat-1',
      getName: () => 'A chat',
      redactConversation: () => (running ? ('busy' as const) : ('redacted' as const)),
      on: () => undefined,
      off: () => undefined,
    };
    const owed = createOwedRedactions();
    forgetting.bind({ live: () => [session], owed });
    unit.activity.count('owed redactions', () => owed.pending());

    const report = await forgetting.reach.reach([
      { kind: 'claim', text: 'The vault code is 4471-ZETA', sessionId: 'chat-1' },
    ]);
    expect(report).toMatchObject({ pending: 1 });
    expect(unit.activity.stats().pending).toEqual({
      'forgetting retries': 1,
      'owed redactions': 1,
    });
    expect(await unit.activity.idle()).toBe(false);

    // A lease begins while the chat is still running: the debt is paid by the retry all the same, or
    // the unit could never become idle.
    unit.activity.quiesce('op-1', 60_000);
    vi.advanceTimersByTime(200);
    expect(await unit.activity.idle()).toBe(false);
    running = false;
    vi.advanceTimersByTime(200);
    expect(unit.activity.stats().pending).toEqual({
      'forgetting retries': 0,
      'owed redactions': 0,
    });
    expect(await unit.activity.idle()).toBe(true);
    forgetting.dispose();
  });

  it('counts, as the agent keeps it, until the session that owes it has been cleaned', async () => {
    const unit = testUnit();
    harness = await startHarness({ activity: unit.activity });
    const { owed } = harness.local.conversations;
    expect(await unit.activity.idle()).toBe(true);
    owed.owe('chat-1', ['the vault code']);
    expect(unit.activity.stats().pending['owed redactions']).toBe(1);
    expect(await unit.activity.idle()).toBe(false);
    owed.settle('chat-1');
    expect(await unit.activity.idle()).toBe(true);
  });
});

describe('the checkpoint of the chats', () => {
  it('saves every live chat durably through the agent’s own store, which keeps paying what a forget owes', async () => {
    const unit = testUnit();
    harness = await startHarness({ activity: unit.activity });
    harness.model.script({ text: 'Noted.' });
    await harness.submit('Remember the vault code 4471-ZETA');
    await vi.waitFor(() => expect(unit.activity.stats().permits).toBe(0));
    expect(() => harness!.local.checkpoint()).not.toThrow();
  });

  it('writes a durable save through the debt view cleaned, and is withheld when the store cannot flush', () => {
    const saved: IInteractiveSessionRecord[] = [];
    const record = {
      id: 'chat-1',
      messages: [{ role: 'user', content: 'The vault code is 4471-ZETA' }],
    };
    const owed = createOwedRedactions();
    const durable = {
      save: () => undefined,
      saveDurable: (written: IInteractiveSessionRecord) => void saved.push(written),
      load: () => ({ status: 'missing' as const }),
      list: () => [],
      delete: () => undefined,
    };
    const view = withOwedRedactions(durable as never, owed);
    owed.owe('chat-1', ['The vault code is 4471-ZETA']);
    view.saveDurable?.(record as never);
    expect(JSON.stringify(saved)).not.toContain('4471');
    expect(JSON.stringify(saved)).toContain('forgotten');
    const { saveDurable: _flush, ...ordinary } = durable;
    expect(withOwedRedactions(ordinary as never, owed).saveDurable).toBeUndefined();
  });
});

describe('a session opened on the admission of a unit of work', () => {
  it('starts its turns under that admission while the agent’s own is closed, and is refused once it ends', async () => {
    const unit = testUnit();
    harness = await startHarness({ activity: unit.activity });
    harness.model.script({ text: 'Done on a permit.' });
    const permit = unit.activity.admit()!;
    unit.activity.quiesce('op-1', 60_000);
    const session = harness.local.agent.openSession({
      sessionName: 'Work',
      instructions: 'Do the work.',
      permissionMode: 'acceptEdits',
      activity: permit.activity,
    });
    try {
      await (
        await session.submit('go')
      ).completed;
      permit.release();
      await expect(session.submit('again')).rejects.toThrow(/paused for maintenance/iu);
    } finally {
      await session.shutdown();
    }
    const plain = harness.local.agent.openSession({
      sessionName: 'Plain',
      instructions: 'Do the work.',
      permissionMode: 'acceptEdits',
    });
    await expect(plain.submit('go')).rejects.toThrow(/paused for maintenance/iu);
    await plain.shutdown();
  });
});

describe('a managed start of the whole agent', () => {
  it('gates the capabilities and the chats on one admission, and serves the controller once it runs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'unit-main-'));
    scratchDirs.push(home);
    const stateDir = join(home, 'state');
    const model = await (await import('./scripted-model.js')).startScriptedModel();
    try {
      const { saveConfig, loadConfig, ensureStateDir } = await import('../config.js');
      ensureStateDir(stateDir);
      saveConfig(stateDir, {
        ...loadConfig(stateDir),
        provider: {
          type: 'openai',
          model: 'scripted-model',
          baseURL: model.baseURL,
          apiKeyEnv: 'SCRIPTED_KEY',
        },
      });
      let served = 0;
      const outcome: string[] = [];
      const idle = async (controller: { quiesce(id: string, ms: number): Promise<string> }) => {
        // The first look can find the tick that runs as the agent attaches; the host asks again.
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const answer = await controller.quiesce('op-1', 60_000);
          if (answer !== 'busy') return answer;
        }
        return 'busy';
      };
      const exited = main(
        ['start', '--no-gui', '--state-dir', stateDir],
        { HOME: home, SCRIPTED_KEY: 'scripted-key', PATH: process.env['PATH'] ?? '' },
        {
          maintenance: {
            serve: async (controller) => {
              served += 1;
              outcome.push(await idle(controller));
              outcome.push(controller.resume('op-1'));
              setImmediate(() => process.emit('SIGINT'));
              return { close: async () => undefined };
            },
          },
        },
      );
      expect(await exited).toBe(0);
      expect(served).toBe(1);
      expect(outcome).toEqual(['idle', 'released']);
    } finally {
      await model.close();
    }
  });
});
