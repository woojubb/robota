/**
 * Which chat a start opens: an empty one an earlier start left is continued, as a new chat of this
 * start, instead of adding another to the list; a chat with messages, one another agent is in and one
 * the store does not verify as the owner's are left alone.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FunctionTool } from '@robota-sdk/agent-core';
import { decorateSessionStore } from '@robota-sdk/agent-framework';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { PERSONAL_CONTRIBUTIONS } from '../compose.js';
import { startLocalMode } from '../base/server/local-mode.js';
import { createMaintenanceController } from '../base/unit/maintenance-control.js';
import { createProviderFromProfile } from '../settings/provider.js';
import { startHarness } from '../testing/harness.js';
import { offeredTools, startScriptedModel } from '../testing/scripted-model.js';
import { testUnit } from '../testing/unit-kit.js';

import type { ISessionStoreScan } from '@robota-sdk/agent-interface/session';
import type { ILocalMode, ILocalModeOptions } from '../base/server/local-mode.js';
import type { IHarness } from '../testing/harness.js';
import type { IScriptedModel } from '../testing/scripted-model.js';

/** Whether the chats' store says of every record that nothing verifies it as the owner's. */
const stores = vi.hoisted(() => ({ unverified: false }));
vi.mock('../base/sessions/session-stores.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../base/sessions/session-stores.js')>();
  return {
    ...actual,
    createPersonalSessionStore: (...args: Parameters<typeof actual.createPersonalSessionStore>) => {
      const store = actual.createPersonalSessionStore(...args);
      if (!stores.unverified) return store;
      const scan = (): ISessionStoreScan => ({
        locked: 0,
        entries: store
          .list()
          .map((entry) =>
            entry.outcome.status === 'valid'
              ? { ...entry, outcome: { ...entry.outcome, authorship: 'unverified' as const } }
              : entry,
          ),
      });
      return decorateSessionStore(store, { scan });
    },
  };
});

let stateDir: string;
const started: IHarness[] = [];

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'personal-agent-start-chat-'));
});
afterEach(async () => {
  stores.unverified = false;
  for (const harness of started.splice(0)) await harness.close();
  rmSync(stateDir, { recursive: true, force: true });
});

async function start(options: Parameters<typeof startHarness>[0] = {}): Promise<IHarness> {
  const harness = await startHarness({ stateDir, ...options });
  started.push(harness);
  await harness.local.primary.whenInitialized();
  return harness;
}

async function stop(harness: IHarness): Promise<void> {
  started.splice(started.indexOf(harness), 1);
  await harness.close();
}

interface IListedChat {
  readonly id: string;
  readonly messageCount: number;
}

/** The chat list a page is shown, and the chat it opens on. */
function chatList(
  local: ILocalMode,
): Promise<{ currentSessionId: string; sessions: IListedChat[] }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(local.wsUrl);
    socket.once('error', reject);
    socket.once('open', () =>
      socket.send(JSON.stringify({ type: 'list-sessions', requestId: 'chats' })),
    );
    socket.on('message', (data) => {
      const frame = JSON.parse(String(data)) as { type: string; listing: never };
      if (frame.type !== 'sessions') return;
      socket.close();
      resolve(frame.listing);
    });
  });
}

describe('the chat a start opens', () => {
  it('is the empty chat the last start left, however often the agent starts', async () => {
    const first = await start();
    const { sessionId } = first.local.primary;
    await stop(first);

    for (let again = 0; again < 2; again += 1) {
      const next = await start();
      expect(await chatList(next.local)).toMatchObject({
        currentSessionId: sessionId,
        sessions: [{ id: sessionId, messageCount: 0 }],
      });
      await stop(next);
    }

    const last = await start();
    last.model.script({ text: 'Here.' });
    expect((await last.submit('Hello')).text).toBe('Here.');
    const { sessions } = await chatList(last.local);
    expect(sessions.map((chat) => chat.id)).toEqual([sessionId]);
    expect(sessions[0]!.messageCount).toBeGreaterThan(0);
  });

  it('is never one with messages, also when its only turn failed', async () => {
    const first = await start();
    first.model.script({ cut: true });
    await first.submit('A question nobody answered');
    const said = first.local.primary.sessionId;
    await stop(first);

    const second = await start();
    const { currentSessionId, sessions } = await chatList(second.local);
    expect(currentSessionId).not.toBe(said);
    expect(sessions.map((chat) => chat.id).sort()).toEqual([said, currentSessionId].sort());
  });

  it('is never one another live agent on the same state folder is in', async () => {
    const first = await start();
    const second = await start();
    const held = first.local.primary.sessionId;
    const own = second.local.primary.sessionId;
    expect(own).not.toBe(held);

    // Both chats still save what is said in them.
    for (const harness of [first, second]) {
      harness.model.script({ text: 'Saved.' });
      await harness.submit('Keep this');
    }
    const { sessions } = await chatList(second.local);
    expect(sessions.map((chat) => chat.id).sort()).toEqual([held, own].sort());
    for (const chat of sessions) expect(chat.messageCount).toBeGreaterThan(0);
  });

  it('is never one the store does not verify as the owner’s', async () => {
    const first = await start();
    const { sessionId } = first.local.primary;
    await stop(first);

    stores.unverified = true;
    const second = await start();
    expect(second.local.primary.sessionId).not.toBe(sessionId);
  });

  it('is the one a managed unit stopped in, although its process has not ended yet', async () => {
    const unit = testUnit();
    const first = await start({ activity: unit.activity });
    const { sessionId } = first.local.primary;
    const controller = createMaintenanceController({
      activity: unit.activity,
      stateDir,
      closeIngress: () => first.local.closeIngress(),
      closeBrowser: () => first.capabilities.browser.close(),
      checkpointSessions: () => first.local.checkpoint(),
      releaseSessions: () => first.local.releaseSessions(),
      clearProcesses: async () => ({ status: 'cleared', killed: 0 }),
    });
    unit.activity.quiesce('op-1', 60_000);
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });

    const second = await start();
    expect(await chatList(second.local)).toMatchObject({
      currentSessionId: sessionId,
      sessions: [{ id: sessionId }],
    });
  });
});

describe('an empty chat a start continues', () => {
  let model: IScriptedModel;
  beforeEach(async () => {
    model = await startScriptedModel();
  });
  afterEach(() => model.close());

  const tool = (name: string): FunctionTool =>
    new FunctionTool(
      { name, description: name, parameters: { type: 'object', properties: {} } },
      async () => name,
    );
  const startWith = (
    options: Pick<ILocalModeOptions, 'tools' | 'chatTools' | 'instructions' | 'permissionMode'>,
  ): Promise<ILocalMode> =>
    startLocalMode({
      contributions: PERSONAL_CONTRIBUTIONS,
      model: 'scripted-model',
      stateDir,
      provider: createProviderFromProfile(
        { type: 'openai', model: 'scripted-model', baseURL: model.baseURL, apiKeyEnv: 'KEY' },
        { KEY: 'k' },
      ),
      gui: false,
      ...options,
    });

  it('has the tools, instructions and permission mode of this start', async () => {
    const before = await startWith({
      tools: [tool('OldTool')],
      chatTools: [tool('OldChatTool')],
      instructions: 'The old instructions.',
      permissionMode: 'plan',
    });
    await before.primary.whenInitialized();
    const { sessionId } = before.primary;
    await before.stop();

    const now = await startWith({
      tools: [tool('NewTool')],
      chatTools: [tool('NewChatTool')],
      instructions: 'The new instructions.',
    });
    try {
      await now.primary.whenInitialized();
      expect(now.primary.sessionId).toBe(sessionId);
      expect(now.primary.getSession().getPermissionMode()).toBe('acceptEdits');
      await now.primary.submit('What can you do?');
      const request = model.requests[0]!;
      expect(offeredTools(request)).toEqual(expect.arrayContaining(['NewTool', 'NewChatTool']));
      expect(offeredTools(request)).not.toContain('OldTool');
      expect(offeredTools(request)).not.toContain('OldChatTool');
      const system = request.messages.filter((message) => message.role === 'system');
      expect(system).toHaveLength(1);
      expect(String(system[0]!.content)).toContain('The new instructions.');
      expect(String(system[0]!.content)).toContain('**Permission mode:** acceptEdits');
      expect(String(system[0]!.content)).not.toContain('The old instructions.');

      // What the chat saved of the start that made it is replaced too.
      const saved = now.agent.runtime.sessionStore!.load(sessionId);
      if (saved.status !== 'valid') throw new Error('the chat has no record');
      const names = saved.record.toolSchemas?.map((schema) => schema.name);
      expect(names).toContain('NewTool');
      expect(names).not.toContain('OldTool');
      expect(saved.record.systemPrompt).toContain('The new instructions.');
    } finally {
      await now.stop();
    }
  });
});
