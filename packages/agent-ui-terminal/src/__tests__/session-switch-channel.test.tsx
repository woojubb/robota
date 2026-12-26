/**
 * Session-switch channel ownership at the App boundary.
 *
 * A switch can lose the conversation context between render.tsx, App.tsx and
 * TuiInteractionChannel, and InteractiveSession-level tests stay green through that.
 * These tests render the REAL App with a mocked createChannel factory and drive
 * switches through the real SessionPicker, pinning the factory-call contract.
 * The factory is the SOLE channel source: App creates the initial
 * channel in its useState initializer and replaces it on every switch.
 */

import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { holdProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { createNodeHostSessionStore } from '@robota-sdk/agent-framework/node';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import App from '../App.js';
import { ScreenReaderProvider } from '../screen-reader-context.js';
import { TuiStateManager } from '../tui-state-manager.js';
import { press, settle } from './helpers/ink-input.js';
import { renderApp } from './helpers/render-app.js';

import type { ITuiCliAdapter } from '../tui-cli-adapter.js';
import type { ITuiAppChannelPort } from '../tui-app-channel-port.js';
import type { IExecutionWorkspaceEntry } from '@robota-sdk/agent-interface/execution';
import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';

const PICKER = 'Select a session to resume';
/** What stopping a channel answers when its session shut down in time. */
const SHUT_DOWN = { outcome: 'finished' } as const;
/** What the session of a channel emits when the operator runs `/resume` there. */
const SHOW_PICKER = { intent: { type: 'show-session-picker' }, requesterDriverId: 'owner' };

interface IFakeChannel {
  sessionName: string | undefined;
  stateManager: TuiStateManager;
  onChange: (() => void) | null;
  isShuttingDown: boolean;
  permissionRequest: null;
  pendingUserAction: null;
  start: ReturnType<typeof vi.fn>;
  stop: Mock<ITuiAppChannelPort['stop']>;
  handleInput: ReturnType<typeof vi.fn>;
  abort: Mock<ITuiAppChannelPort['abort']>;
  cancelQueue: Mock<ITuiAppChannelPort['cancelQueue']>;
  shutdown: ReturnType<typeof vi.fn>;
  selectExecutionWorkspaceEntry: Mock<ITuiAppChannelPort['selectExecutionWorkspaceEntry']>;
  readExecutionWorkspaceDetail: ReturnType<typeof vi.fn>;
  getSession: () => unknown;
  getRegistry: () => unknown;
  /** Test handle: emit a session event to this channel's subscribers (`ui_intent` path). */
  emitSessionEvent: (event: string, payload: unknown) => void;
  /** Test handle: how many subscribers `event` has. */
  subscribers: (event: string) => number;
  /** Test handle: which resumeSessionId this channel was created for. */
  createdFor: string | undefined;
}

function createFakeChannel(createdFor: string | undefined): IFakeChannel & ITuiAppChannelPort {
  // App subscribes to `ui_intent` on the session.
  const sessionListeners = new Map<string, Set<(payload: unknown) => void>>();
  const fakeSession = {
    // Required. `useTuiChannel` reads the co-drive queue length live from the session; the
    // `?.() ?? …` that tolerated its absence was a branch nothing could take once the member became
    // required, and a wrong count if it ever did.
    getPendingCount: (): number => 0,
    getName: (): string | undefined => undefined,
    getSession: (): never => {
      throw new Error('session not initialized (test fake)');
    },
    getFullHistory: (): never[] => [],
    setName: vi.fn(),
    shutdown: vi.fn(async () => {}),
    sendAgentJob: vi.fn(async () => {}),
    on: (event: string, handler: (payload: unknown) => void): void => {
      const set = sessionListeners.get(event) ?? new Set<(payload: unknown) => void>();
      set.add(handler);
      sessionListeners.set(event, set);
    },
    off: (event: string, handler: (payload: unknown) => void): void => {
      sessionListeners.get(event)?.delete(handler);
    },
  };
  const fakeRegistry = {
    getCommands: (): never[] => [],
    getSubcommands: (): never[] => [],
  };
  const manager = new TuiStateManager();
  let onChange: (() => void) | null = null;
  const fake: IFakeChannel & ITuiAppChannelPort = {
    terminalHandoffController: undefined,
    sessionName: undefined,
    stateManager: manager,
    onChange: null,
    isShuttingDown: false,
    permissionRequest: null,
    pendingUserAction: null,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => SHUT_DOWN),
    handleInput: vi.fn(async () => {}),
    abort: vi.fn<ITuiAppChannelPort['abort']>(),
    cancelQueue: vi.fn<ITuiAppChannelPort['cancelQueue']>(),
    stopWaitingSelfPacedLoop: vi.fn(async () => {}),
    shutdown: vi.fn(async () => {}),
    selectExecutionWorkspaceEntry: vi.fn<ITuiAppChannelPort['selectExecutionWorkspaceEntry']>(),
    readExecutionWorkspaceDetail: vi.fn(async (entryId: string) => ({ entryId, records: [] })),
    getSession: () => fakeSession,
    getRegistry: () => fakeRegistry,
    subscribe: (handler) => {
      onChange = handler;
      fake.onChange = handler;
      return () => {
        if (onChange === handler) onChange = null;
        if (fake.onChange === handler) fake.onChange = null;
      };
    },
    getSnapshot: () => ({
      history: manager.history,
      streamingText: manager.streamingText,
      activeTools: manager.activeTools,
      isThinking: manager.isThinking,
      isAborting: manager.isAborting,
      lastErrorMessage: manager.lastErrorMessage,
      isStalled: manager.isStalled,
      sessionEventNotices: manager.sessionEventNotices,
      isShuttingDown: false,
      pendingPrompt: manager.pendingPrompt,
      pendingCount: 0,
      executionWorkspaceSnapshot: manager.executionWorkspaceSnapshot,
      ...(manager.selectedExecutionEntryId === undefined
        ? {}
        : { selectedExecutionEntryId: manager.selectedExecutionEntryId }),
      permissionRequest: null,
      pendingUserAction: null,
      contextState: manager.contextState,
    }),
    getSessionUiEventPort: () => fakeSession,
    getCommandQueryPort: () => fakeRegistry,
    getRuntimeStatusSnapshot: (permissionMode) => ({ permissionMode, sessionId: '' }),
    addEntry: (entry) => {
      manager.addEntry(entry);
      onChange?.();
    },
    sendAgentJob: vi.fn(async () => {}),
    resolveUserAction: vi.fn(),
    emitSessionEvent: (event, payload) => {
      for (const handler of [...(sessionListeners.get(event) ?? [])]) handler(payload);
    },
    subscribers: (event) => sessionListeners.get(event)?.size ?? 0,
    createdFor,
  };
  return fake;
}

function createFakeStore(records: IInteractiveSessionRecord[]): IInteractiveSessionStore {
  const store: Omit<IInteractiveSessionStore, 'claim' | 'lend' | 'hasWriter'> = {
    save: () => undefined,
    load: (id) => {
      const record = records.find((r) => r.id === id);
      return record === undefined ? { status: 'missing' } : { status: 'valid', record };
    },
    list: () => records.map((record) => ({ id: record.id, outcome: { status: 'valid', record } })),
    delete: () => undefined,
  };
  return withHoldReadClaim(store);
}

function sessionRecord(
  id: string,
  cwd: string,
  updatedAt = '2026-06-13T00:00:00.000Z',
): IInteractiveSessionRecord {
  return {
    id,
    cwd,
    createdAt: '2026-06-13T00:00:00.000Z',
    updatedAt,
    messages: [
      { role: 'user', content: `hello from ${id}` },
      { role: 'assistant', content: `reply in ${id}` },
    ] as IInteractiveSessionRecord['messages'],
  };
}

/** The picker lists sessions newest-first; bumping updatedAt puts a record on top. */
function touch(records: IInteractiveSessionRecord[], id: string, updatedAt: string): void {
  const record = records.find((r) => r.id === id);
  if (!record) throw new Error(`no record ${id}`);
  record.updatedAt = updatedAt;
}

function createCliAdapter(settingsPath: string): ITuiCliAdapter {
  return {
    getUserSettingsPath: () => settingsPath,
    readSettings: () => ({}),
    reloadPluginCommandSource: vi.fn(),
    applyActiveModelChange: vi.fn().mockReturnValue({ applied: true }),
    getGitBranch: vi.fn().mockReturnValue(undefined),
    getProviderDisplayName: vi.fn((type: string) => type),
  };
}

/** Runs `/resume` on `channel`, once the app has subscribed to its session. */
async function openResumePicker(channel: IFakeChannel): Promise<void> {
  expect(channel.subscribers('ui_intent')).toBe(1);
  await settle(() => channel.emitSessionEvent('ui_intent', SHOW_PICKER));
}

describe('App session-switch channel ownership', () => {
  let cwd: string;
  let created: IFakeChannel[];
  let createChannel: Mock<React.ComponentProps<typeof App>['createChannel']>;
  let initialStartError: Error | undefined;
  let initialStartIntent: boolean;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'agent-switch-'));
    created = [];
    initialStartError = undefined;
    initialStartIntent = false;
    createChannel = vi.fn<React.ComponentProps<typeof App>['createChannel']>((resumeSessionId) => {
      const fake = createFakeChannel(resumeSessionId);
      if (created.length === 0 && initialStartError !== undefined) {
        fake.start.mockRejectedValueOnce(initialStartError);
      } else if (created.length === 0 && initialStartIntent) {
        fake.start.mockImplementationOnce(async () => {
          fake.emitSessionEvent('ui_intent', SHOW_PICKER);
        });
      }
      created.push(fake);
      return fake;
    });
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  async function openApp(options?: { sessionIds?: string[]; showSessionPickerOnStart?: boolean }) {
    const ids = options?.sessionIds ?? ['session-aaaaaaaa', 'session-bbbbbbbb'];
    const records = ids.map((id) => sessionRecord(id, cwd));
    const store = createFakeStore(records);
    const view = await renderApp(
      <App
        cwd={cwd}
        createChannel={createChannel}
        sessionStore={store}
        showSessionPickerOnStart={options?.showSessionPickerOnStart ?? true}
        cliAdapter={createCliAdapter(join(cwd, 'settings.json'))}
      />,
    );
    return { ...view, records };
  }

  it('asks before continuing a fork when another job is running', async () => {
    const forkId = 'session-aaaaaaaa';
    const { stdin, lastFrame, unmount } = await openApp({ showSessionPickerOnStart: false });
    const initial = created[0]!;
    const base = {
      kind: 'background_task' as const,
      taskKind: 'agent' as const,
      origin: { kind: 'slash_command' as const, sessionId: 'parent' },
      state: 'working' as const,
      subtitle: 'general-purpose',
      unread: false,
      attention: 'none' as const,
      visibility: 'default' as const,
      updatedAt: '2026-11-05T00:00:00.000Z',
    };
    initial.stateManager.executionWorkspaceSnapshot = {
      sessionId: 'parent',
      selectedEntryId: 'task:fork',
      updatedAt: base.updatedAt,
      entries: [
        {
          ...base,
          id: 'task:fork',
          sourceId: 'fork',
          title: 'fork',
          status: 'completed',
          controls: ['select', 'attach'],
          resumeSessionId: forkId,
        },
        {
          ...base,
          id: 'task:other',
          sourceId: 'other',
          title: 'other',
          status: 'running',
          controls: ['select', 'cancel'],
        },
      ],
    };
    await settle(() => initial.onChange?.());
    await press(stdin, '\x02');
    expect(lastFrame()).toContain('Execution workspace');
    await press(stdin, 'a');
    expect(lastFrame()).toContain('1 background job is still running');
    await press(stdin, '\x02');
    expect(lastFrame()).not.toContain('Execution workspace');
    await press(stdin, '\r'); // Default is No.
    expect(initial.stop).not.toHaveBeenCalled();
    expect(createChannel).toHaveBeenCalledTimes(1);

    await press(stdin, '\x02');
    expect(lastFrame()).toContain('Execution workspace');
    await press(stdin, 'a');
    expect(lastFrame()).toContain('1 background job is still running');
    await press(stdin, 'y');
    expect(createChannel).toHaveBeenCalledTimes(2);
    expect(initial.stop).toHaveBeenCalledTimes(1);
    expect(createChannel).toHaveBeenLastCalledWith(forkId);
    unmount();
  });

  it('reads earlier fork output from the actual background view on the user key', async () => {
    const { stdin, lastFrame, unmount } = await openApp({ showSessionPickerOnStart: false });
    const initial = created[0]!;
    initial.readExecutionWorkspaceDetail.mockImplementation(async (_id, cursor) => ({
      entryId: 'task:fork',
      records: cursor ? [{ id: 'earlier', kind: 'message', text: 'earlier fork output' }] : [],
    }));
    initial.stateManager.executionWorkspaceSnapshot = {
      sessionId: 'parent',
      selectedEntryId: 'task:fork',
      updatedAt: '2026-11-05T00:00:00.000Z',
      entries: [
        {
          id: 'task:fork',
          sourceId: 'fork',
          kind: 'background_task',
          taskKind: 'agent',
          origin: { kind: 'slash_command', sessionId: 'parent' },
          status: 'running',
          state: 'working',
          title: 'fork',
          unread: false,
          attention: 'none',
          visibility: 'default',
          updatedAt: '2026-11-05T00:00:00.000Z',
          controls: ['select', 'send', 'attach'],
          resumeSessionId: 'session-aaaaaaaa',
        },
      ],
    };
    initial.stateManager.selectedExecutionEntryId = 'task:fork';
    await settle(() => initial.onChange?.());
    expect(lastFrame()).toContain('Earlier output');
    expect(initial.readExecutionWorkspaceDetail).toHaveBeenCalledWith('task:fork', undefined);
    await press(stdin, '\x0f');
    expect(initial.readExecutionWorkspaceDetail).toHaveBeenCalledWith('task:fork', { offset: 0 });
    expect(lastFrame()).toContain('earlier fork output');
    unmount();
  });

  it('the factory is the sole channel source — once at mount, once per switch with the selected sessionId', async () => {
    const { stdin, lastFrame } = await openApp();
    expect(lastFrame()).toContain(PICKER);

    // Initial channel from the useState initializer, exactly once.
    expect(createChannel).toHaveBeenCalledTimes(1);
    expect(createChannel).toHaveBeenNthCalledWith(1, undefined);

    await press(stdin, '\r'); // select first item (newest first — equal timestamps keep list order)

    // The switch asks the factory for exactly one channel with the id.
    expect(createChannel).toHaveBeenCalledTimes(2);
    expect(createChannel).toHaveBeenNthCalledWith(2, 'session-aaaaaaaa');
  });

  it('a key typed as the picker appears picks from it', async () => {
    const { stdin, atFrame } = await openApp({ showSessionPickerOnStart: false });
    await new Promise<void>((switched) => {
      createChannel.mockImplementationOnce((resumeSessionId) => {
        switched();
        return createFakeChannel(resumeSessionId);
      });
      atFrame(PICKER, () => stdin.write('\r'));
      // Outside `settle`: React then attaches the picker's listener a turn after the frame, as it does
      // for a real session event, and the key is typed in between.
      created[0]!.emitSessionEvent('ui_intent', SHOW_PICKER);
    });
    expect(createChannel).toHaveBeenLastCalledWith('session-aaaaaaaa');
  });

  it('the previous channel is stopped before the new one becomes active', async () => {
    const { stdin, lastFrame } = await openApp();
    expect(lastFrame()).toContain(PICKER);
    const initialChannel = created[0]!;
    expect(initialChannel.start).toHaveBeenCalled();

    await press(stdin, '\r');

    // Old channel released by the switch handler; final App teardown belongs to renderApp's
    // awaitable composition boundary.
    expect(initialChannel.stop).toHaveBeenCalled();
    expect(created).toHaveLength(2);
    const newChannel = created[1]!;
    expect(newChannel.start).toHaveBeenCalled();
    expect(newChannel.stop).not.toHaveBeenCalled();

    // Ordering: old stop() was invoked BEFORE the factory built
    // the replacement channel (stop-before-active contract).
    const stopOrder = initialChannel.stop.mock.invocationCallOrder[0]!;
    const replacementOrder = createChannel.mock.invocationCallOrder[1]!;
    expect(stopOrder).toBeLessThan(replacementOrder);
  });

  it('waits for the prior stop to finish before constructing the replacement', async () => {
    const { stdin, lastFrame } = await openApp();
    expect(lastFrame()).toContain(PICKER);
    const initialChannel = created[0]!;
    let releaseStop: (() => void) | undefined;
    initialChannel.stop.mockImplementationOnce(
      () => new Promise((resolve) => (releaseStop = () => resolve(SHUT_DOWN))),
    );

    await press(stdin, '\r');
    expect(initialChannel.stop).toHaveBeenCalledTimes(1);
    expect(createChannel).toHaveBeenCalledTimes(1);
    expect(lastFrame()).not.toContain(PICKER);

    await settle(() => releaseStop?.());
    expect(createChannel).toHaveBeenCalledTimes(2);
    expect(createChannel).toHaveBeenNthCalledWith(2, 'session-aaaaaaaa');
  });

  it('says in the new transcript that the session left behind had not finished shutting down', async () => {
    const { stdin } = await openApp();
    created[0]!.stop.mockResolvedValueOnce({ outcome: 'left', afterMs: 5000 });

    await press(stdin, '\r');

    const said = JSON.stringify(created[1]!.stateManager.history);
    expect(said).toContain('had not finished shutting down after 5 seconds');
    expect(said).toContain('the end of that turn may not be saved');
  });

  it('says in the new transcript why the shutdown of the session left behind failed', async () => {
    const { stdin } = await openApp();
    created[0]!.stop.mockResolvedValueOnce({
      outcome: 'failed',
      error: new Error('a module would not end'),
    });

    await press(stdin, '\r');

    expect(JSON.stringify(created[1]!.stateManager.history)).toContain(
      'did not shut down properly: a module would not end',
    );
  });

  it('says nothing about a session that shut down in time', async () => {
    const { stdin } = await openApp();

    await press(stdin, '\r');

    expect(created).toHaveLength(2);
    expect(created[1]!.stateManager.history).toEqual([]);
  });

  it('does not construct a replacement after App unmounts during an in-flight switch', async () => {
    const { stdin, lastFrame, unmount } = await openApp();
    expect(lastFrame()).toContain(PICKER);
    let releaseStop: (() => void) | undefined;
    created[0]!.stop.mockImplementationOnce(
      () => new Promise((resolve) => (releaseStop = () => resolve(SHUT_DOWN))),
    );

    await press(stdin, '\r');
    expect(created[0]!.stop).toHaveBeenCalledTimes(1);
    unmount();
    await settle(() => releaseStop?.());

    expect(createChannel).toHaveBeenCalledTimes(1);
  });

  it('keeps the old channel selected and renders a stop failure', async () => {
    const { stdin, lastFrame } = await openApp();
    expect(lastFrame()).toContain(PICKER);
    created[0]!.stop.mockRejectedValueOnce(new Error('transport stop failed'));

    await press(stdin, '\r');
    expect(lastFrame()).toContain('Session switch failed: transport stop failed');

    expect(createChannel).toHaveBeenCalledTimes(1);
    expect(lastFrame()).toContain('Press Enter to retry.');

    await press(stdin, '\r');
    expect(createChannel).toHaveBeenCalledTimes(2);
    // One failed switch and one successful retry.
    expect(created[0]!.stop).toHaveBeenCalledTimes(2);
  });

  it('App renders from the factory alone — no channel prop exists', async () => {
    // createChannel is required and `channel` is not a prop (enforced at the type level —
    // passing one is a compile error). This pins the runtime half: a render with
    // only the factory boots, starts the initial channel, and keeps rendering.
    const { lastFrame } = await openApp();

    expect(lastFrame()).toBeTruthy();
    expect(createChannel).toHaveBeenCalledTimes(1);
    expect(created[0]!.start).toHaveBeenCalled();
  });

  it('renders a start failure, blocks normal input, and retries on Enter', async () => {
    initialStartError = new Error('transport start failed');
    const { stdin, lastFrame } = await openApp();
    expect(lastFrame()).toContain('TUI start failed: transport start failed');
    expect(lastFrame()).toContain('Press Enter to retry.');

    await press(stdin, '\r');
    expect(created[0]!.start).toHaveBeenCalledTimes(2);
    expect(createChannel).toHaveBeenCalledTimes(1);
    expect(lastFrame()).toContain(PICKER);
  });

  it('ignores workspace shortcuts while recovery owns input', async () => {
    initialStartError = new Error('transport start failed');
    const { stdin, lastFrame } = await openApp({ showSessionPickerOnStart: false });
    expect(lastFrame()).toContain('TUI start failed: transport start failed');

    await press(stdin, '\x02'); // Ctrl+B must not mutate hidden overlay state.
    await press(stdin, '\r');
    expect(created[0]!.start).toHaveBeenCalledTimes(2);

    expect(lastFrame()).not.toContain('Execution workspace');
  });

  it('subscribes to UI events before channel startup', async () => {
    initialStartIntent = true;
    const { lastFrame } = await openApp({ showSessionPickerOnStart: false });

    expect(lastFrame()).toContain(PICKER);
  });

  it('consecutive switches A→B→C create one channel per switch and stop each prior channel', async () => {
    // Selection always takes the top (newest) entry; arrow-key navigation itself
    // is covered by ListPicker.test.tsx. updatedAt ordering decides the target.
    const ids = ['aaaaaaaa-1111', 'bbbbbbbb-2222', 'cccccccc-3333'];
    const { stdin, lastFrame, records } = await openApp({ sessionIds: ids });
    touch(records, 'aaaaaaaa-1111', '2026-06-13T01:00:00.000Z'); // A on top
    expect(lastFrame()).toContain(PICKER);

    // Mount creates the initial channel (factory call 1, undefined).
    expect(createChannel).toHaveBeenNthCalledWith(1, undefined);
    const channelInitial = created[0]!;

    // Switch 1: pick A (top) from the startup picker.
    await press(stdin, '\r');
    expect(createChannel).toHaveBeenCalledTimes(2);
    expect(createChannel).toHaveBeenNthCalledWith(2, 'aaaaaaaa-1111');
    expect(channelInitial.stop).toHaveBeenCalled();
    const channelA = created[1]!;

    // Switch 2: reopen the picker via the requester-routed ui_intent (real /resume path since
    // The session emits `ui_intent` and the owner surface renders it).
    touch(records, 'bbbbbbbb-2222', '2026-06-13T02:00:00.000Z'); // B on top
    await openResumePicker(channelA);
    expect(lastFrame()).toContain('> bbbbbbbb');
    await press(stdin, '\r');
    expect(createChannel).toHaveBeenCalledTimes(3);
    expect(createChannel).toHaveBeenNthCalledWith(3, 'bbbbbbbb-2222');
    expect(channelA.stop).toHaveBeenCalled();
    const channelB = created[2]!;
    expect(channelB.start).toHaveBeenCalled();

    // Switch 3: same drill from B to C.
    touch(records, 'cccccccc-3333', '2026-06-13T03:00:00.000Z'); // C on top
    await openResumePicker(channelB);
    expect(lastFrame()).toContain('> cccccccc');
    await press(stdin, '\r');
    expect(createChannel).toHaveBeenCalledTimes(4);
    expect(createChannel).toHaveBeenNthCalledWith(4, 'cccccccc-3333');
    expect(channelB.stop).toHaveBeenCalled();

    const channelC = created[3]!;
    expect(channelC.start).toHaveBeenCalled();
    expect(channelC.stop).not.toHaveBeenCalled();
    expect(createChannel).toHaveBeenCalledTimes(4);
  });

  /**
   * Stopping a channel cancels the background jobs its session still runs, so a switch that would do
   * that is the person's decision. The picker, `/resume` and a retried switch all end in the same
   * switch, which is where the question is asked.
   */
  describe('switching sessions while background jobs run', () => {
    const FIRST_ROW = 'session-aaaaaaaa';
    const JOBS_QUESTION = /background jobs? (is|are) still running and will be stopped/;

    /** The jobs the session reports, one per status, as its workspace shows them. */
    async function reportJobs(channel: IFakeChannel, statuses: readonly string[]): Promise<void> {
      const entries = statuses.map((status, index) => ({
        id: `task:job_${index}`,
        sourceId: `job_${index}`,
        kind: 'background_task' as const,
        taskKind: 'agent' as const,
        origin: { kind: 'slash_command' as const, sessionId: 'parent' },
        status: status as IExecutionWorkspaceEntry['status'],
        state: 'working' as const,
        title: `job ${index}`,
        subtitle: 'general-purpose',
        unread: false,
        attention: 'none' as const,
        visibility: 'default' as const,
        updatedAt: '2026-11-14T00:00:00.000Z',
        controls: ['select', 'cancel'] as IExecutionWorkspaceEntry['controls'],
      }));
      channel.stateManager.executionWorkspaceSnapshot = {
        sessionId: 'parent',
        selectedEntryId: entries[0]?.id ?? '',
        updatedAt: '2026-11-14T00:00:00.000Z',
        entries,
      };
      await settle(() => channel.onChange?.());
    }

    const said = (channel: IFakeChannel): string => JSON.stringify(channel.stateManager.history);

    /** The startup picker is open and the first channel reports `statuses` as its jobs. */
    async function pickerWithJobs(statuses: readonly string[]) {
      const view = await openApp();
      expect(view.lastFrame()).toContain(PICKER);
      const initial = created[0]!;
      await reportJobs(initial, statuses);
      return { ...view, initial };
    }

    it('asks first, naming the jobs, and a decline keeps the session and its jobs', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs([
        'running',
        'queued',
        'completed',
      ]);

      await press(stdin, '\r'); // the first row of the picker

      expect(initial.stop).not.toHaveBeenCalled();
      expect(createChannel).toHaveBeenCalledTimes(1);
      expect(lastFrame()).toContain('2 background jobs are still running and will be stopped');

      await press(stdin, 'n');

      expect(initial.stop).not.toHaveBeenCalled();
      expect(createChannel).toHaveBeenCalledTimes(1);
      expect(lastFrame()).not.toMatch(JOBS_QUESTION);
      expect(lastFrame()).toContain('Type a message');
      expect(said(initial)).toContain('session not switched');
    });

    it('a bare Enter declines: the question opens on No', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs(['running']);

      await press(stdin, '\r');
      expect(lastFrame()).toContain('1 background job is still running and will be stopped');
      await press(stdin, '\r');

      expect(said(initial)).toContain('session not switched');
      expect(initial.stop).not.toHaveBeenCalled();
      expect(createChannel).toHaveBeenCalledTimes(1);
    });

    it('stops the jobs with the channel and switches when the person confirms', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs(['running', 'waiting_permission']);

      await press(stdin, '\r');
      expect(lastFrame()).toMatch(JOBS_QUESTION);
      expect(initial.stop).not.toHaveBeenCalled();
      await press(stdin, 'y');
      expect(createChannel).toHaveBeenCalledTimes(2);

      expect(initial.stop).toHaveBeenCalledTimes(1);
      expect(createChannel).toHaveBeenNthCalledWith(2, FIRST_ROW);
    });

    it('asks nothing when no job is running', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs(['completed', 'failed']);

      await press(stdin, '\r');
      expect(createChannel).toHaveBeenCalledTimes(2);

      expect(lastFrame()).not.toMatch(JOBS_QUESTION);
      expect(initial.stop).toHaveBeenCalledTimes(1);
      expect(createChannel).toHaveBeenNthCalledWith(2, FIRST_ROW);
    });

    it('asks on the picker `/resume` opens, not only on the startup picker', async () => {
      const { stdin, lastFrame } = await openApp({ showSessionPickerOnStart: false });
      const initial = created[0]!;
      await reportJobs(initial, ['running']);
      await openResumePicker(initial);
      expect(lastFrame()).toContain(PICKER);

      await press(stdin, '\r');
      expect(lastFrame()).toMatch(JOBS_QUESTION);
      expect(initial.stop).not.toHaveBeenCalled();
      await press(stdin, 'n');

      expect(said(initial)).toContain('session not switched');
      expect(initial.stop).not.toHaveBeenCalled();
      expect(createChannel).toHaveBeenCalledTimes(1);
    });

    it('asks again when more jobs started while the question was open, on a fresh No', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs(['running']);

      await press(stdin, '\r');
      expect(lastFrame()).toContain('1 background job is still');
      await reportJobs(initial, ['running', 'running']);
      await press(stdin, 'y');
      expect(lastFrame()).toContain('2 background jobs are still');
      expect(initial.stop).not.toHaveBeenCalled();

      // The new question is its own: the earlier yes does not carry into it.
      await press(stdin, '\r');
      expect(said(initial)).toContain('session not switched');
      expect(initial.stop).not.toHaveBeenCalled();
      expect(createChannel).toHaveBeenCalledTimes(1);
    });

    it('retries a failed switch without asking again what the person already agreed to', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs(['running']);
      initial.stop.mockRejectedValueOnce(new Error('transport stop failed'));

      await press(stdin, '\r');
      expect(lastFrame()).toMatch(JOBS_QUESTION);
      await press(stdin, 'y');
      expect(lastFrame()).toContain('Session switch failed');
      await press(stdin, '\r');
      expect(createChannel).toHaveBeenCalledTimes(2);

      expect(initial.stop).toHaveBeenCalledTimes(2);
      expect(lastFrame()).not.toMatch(JOBS_QUESTION);
    });

    it('a retry asks again, in place of the failure, when more jobs started since the person agreed', async () => {
      const { stdin, lastFrame, initial } = await pickerWithJobs(['running']);
      initial.stop.mockRejectedValueOnce(new Error('transport stop failed'));

      await press(stdin, '\r');
      expect(lastFrame()).toMatch(JOBS_QUESTION);
      await press(stdin, 'y');
      expect(lastFrame()).toContain('Session switch failed');
      await reportJobs(initial, ['running', 'queued']);
      await press(stdin, '\r');
      expect(lastFrame()).toContain('2 background jobs are still');

      expect(lastFrame()).not.toContain('Session switch failed');
      expect(initial.stop).toHaveBeenCalledTimes(1);
    });

    it('in screen-reader mode the question is plain text, answered by typing y or n', async () => {
      const store = createFakeStore([sessionRecord(FIRST_ROW, cwd)]);
      const { stdin, lastFrame } = await renderApp(
        <ScreenReaderProvider enabled={true}>
          <App
            cwd={cwd}
            createChannel={createChannel}
            sessionStore={store}
            showSessionPickerOnStart
            cliAdapter={createCliAdapter(join(cwd, 'settings.json'))}
          />
        </ScreenReaderProvider>,
      );
      expect(lastFrame()).toContain(PICKER);
      const initial = created[0]!;
      await reportJobs(initial, ['running']);

      await press(stdin, '1');
      await press(stdin, '\r');
      expect(lastFrame()).toMatch(JOBS_QUESTION);
      expect(lastFrame()).toContain('Answer y or n and press Enter');
      expect(lastFrame()).not.toMatch(/[╭╮╰╯│]/u);
      await press(stdin, 'n');
      await press(stdin, '\r');
      expect(initial.stop).not.toHaveBeenCalled();
      expect(said(initial)).toContain('session not switched');

      await openResumePicker(initial);
      expect(lastFrame()).toContain(PICKER);
      await press(stdin, '1');
      await press(stdin, '\r');
      expect(lastFrame()).toMatch(JOBS_QUESTION);
      await press(stdin, 'y');
      await press(stdin, '\r');
      expect(createChannel).toHaveBeenCalledTimes(2);
      expect(initial.stop).toHaveBeenCalledTimes(1);
    });

    it('asks nothing of a terminal attached to a host: the host keeps its jobs', async () => {
      const requestSessionSwitch = vi.fn(async () => {});
      const records = [sessionRecord(FIRST_ROW, cwd)];
      const { stdin, lastFrame } = await renderApp(
        <App
          cwd={cwd}
          createChannel={createChannel}
          sessionStore={createFakeStore(records)}
          requestSessionSwitch={requestSessionSwitch}
          showSessionPickerOnStart
          cliAdapter={createCliAdapter(join(cwd, 'settings.json'))}
        />,
      );
      expect(lastFrame()).toContain(PICKER);
      await reportJobs(created[0]!, ['running']);

      await press(stdin, '\r');
      expect(requestSessionSwitch).toHaveBeenCalledTimes(1);

      expect(requestSessionSwitch).toHaveBeenCalledWith(FIRST_ROW);
      expect(lastFrame()).not.toMatch(JOBS_QUESTION);
      expect(created[0]!.stop).not.toHaveBeenCalled();
    });
  });
});

/**
 * The store refuses to claim the session the person picked, because a process or a subagent
 * holds it. The refusal comes from the new channel's own claim, which the in-process switch makes after
 * it has stopped the old one, so a held id is asked about first and the person stays where they are.
 */
describe('picking a session the store will not claim', () => {
  const HELD_ID = 'session_aaaaaaaa-held';
  const FREE_ID = 'session_bbbbbbbb-free';
  const CURRENT_ID = 'session_cccccccc-current';
  const DOWN = '\x1b[B';

  let directory: string;
  let store: IInteractiveSessionStore;
  let created: (IFakeChannel & ITuiAppChannelPort)[];
  let createChannel: Mock<React.ComponentProps<typeof App>['createChannel']>;
  /** Runs inside the factory just before the claim of the picked session, as a writer arriving late would. */
  let beforeClaim: (() => void) | undefined;

  /** A pid no test process has: a marker's record names it for messages only. */
  const OTHER_PID = 4242;
  const heldElsewhere: { abandon(): void }[] = [];

  /** Holds the writer marker of `id` as another process that runs holds it. */
  const holdBy = (id: string): void => {
    heldElsewhere.push(holdProcessMarker(join(directory, 'claims'), id, { pid: OTHER_PID }));
  };

  function stored(id: string, updatedAt: string): IInteractiveSessionRecord {
    return {
      id,
      cwd: directory,
      createdAt: updatedAt,
      updatedAt,
      messages: [
        {
          id: `${id}-m`,
          role: 'assistant',
          content: `reply in ${id}`,
          state: 'complete',
          timestamp: new Date(updatedAt),
        },
      ],
    } as IInteractiveSessionRecord;
  }

  beforeEach(() => {
    directory = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pick-held-')));
    store = createNodeHostSessionStore(directory, { sealing: 'plain' });
    // The held session is the newest, so it is the first row of the picker.
    store.save(stored(FREE_ID, '2026-06-13T00:00:00.000Z'));
    store.save(stored(HELD_ID, '2026-06-13T01:00:00.000Z'));
    store.save(stored(CURRENT_ID, '2026-06-12T00:00:00.000Z'));
    created = [];
    beforeClaim = undefined;
    createChannel = vi.fn<React.ComponentProps<typeof App>['createChannel']>((resumeSessionId) => {
      if (resumeSessionId === HELD_ID) {
        beforeClaim?.();
        // What the new channel's session does while it is built: claim the record it resumes.
        store.claim(HELD_ID);
        throw new Error('the claim was granted, which this test arranges not to happen');
      }
      const fake = createFakeChannel(resumeSessionId);
      // The session the person is on reports its own id, as a started session does.
      fake.getRuntimeStatusSnapshot = (permissionMode) => ({
        permissionMode,
        sessionId: resumeSessionId ?? CURRENT_ID,
      });
      created.push(fake);
      return fake;
    });
  });

  afterEach(() => {
    for (const held of heldElsewhere.splice(0)) held.abandon();
    rmSync(directory, { recursive: true, force: true });
  });

  function renderPicker() {
    return renderApp(
      <App
        cwd={directory}
        createChannel={createChannel}
        sessionStore={store}
        showSessionPickerOnStart
        cliAdapter={createCliAdapter(join(directory, 'settings.json'))}
      />,
    );
  }

  /** What was written into a channel's transcript, as one string. */
  const saidIn = (channel: IFakeChannel): string => JSON.stringify(channel.stateManager.history);

  it('leaves the person on their session with the store’s words, not a blocked UI', async () => {
    const { stdin, lastFrame } = await renderPicker();
    expect(lastFrame()).toContain(PICKER);
    holdBy(HELD_ID);

    await press(stdin, '\r'); // the newest row: the held session
    expect(saidIn(created[0]!)).toContain(`pid ${OTHER_PID}`);

    // Nothing was stopped or built over the held id, and the notice is the store's.
    expect(created[0]!.stop).not.toHaveBeenCalled();
    expect(createChannel).toHaveBeenCalledTimes(1);
    expect(saidIn(created[0]!)).toContain(`Session ${HELD_ID} is open in another process`);
    expect(lastFrame()).not.toContain('Session switch failed');
    expect(lastFrame()).not.toContain('Press Enter to retry');

    // The UI is not blocked: the person picks the other session from the same terminal.
    await openResumePicker(created[0]!);
    expect(lastFrame()).toContain(PICKER);
    await press(stdin, DOWN);
    await press(stdin, '\r');
    expect(createChannel).toHaveBeenCalledTimes(2);
    expect(createChannel).toHaveBeenNthCalledWith(2, FREE_ID);
    expect(created[0]!.stop).toHaveBeenCalledTimes(1);
  });

  it('refuses a held session before asking about jobs: nothing would be stopped, so nothing is asked', async () => {
    const { stdin, lastFrame } = await renderPicker();
    expect(lastFrame()).toContain(PICKER);
    created[0]!.stateManager.executionWorkspaceSnapshot = {
      sessionId: CURRENT_ID,
      selectedEntryId: 'task:job',
      updatedAt: '2026-11-14T00:00:00.000Z',
      entries: [
        {
          id: 'task:job',
          sourceId: 'job',
          kind: 'background_task',
          taskKind: 'agent',
          origin: { kind: 'slash_command', sessionId: CURRENT_ID },
          status: 'running',
          state: 'working',
          title: 'job',
          unread: false,
          attention: 'none',
          visibility: 'default',
          updatedAt: '2026-11-14T00:00:00.000Z',
          controls: ['select', 'cancel'],
        },
      ],
    };
    await settle(() => created[0]!.onChange?.());
    holdBy(HELD_ID);

    await press(stdin, '\r'); // the newest row: the held session
    expect(saidIn(created[0]!)).toContain(`pid ${OTHER_PID}`);

    expect(lastFrame()).not.toContain('will be stopped');
    expect(created[0]!.stop).not.toHaveBeenCalled();
  });

  it('still reopens the session the person is on when they pick it again, though its own claim holds the id', async () => {
    const running = store.claim(CURRENT_ID);
    const { stdin, lastFrame } = await renderPicker();
    expect(lastFrame()).toContain(PICKER);

    await press(stdin, DOWN);
    await press(stdin, DOWN);
    await press(stdin, '\r'); // the oldest row: the session the person is on
    expect(createChannel).toHaveBeenCalledTimes(2);

    expect(createChannel).toHaveBeenNthCalledWith(2, CURRENT_ID);
    expect(created[0]!.stop).toHaveBeenCalledTimes(1);
    running.release();
  });

  it('returns to the session the person was on when the claim is lost after it ended, and does not try the same id again', async () => {
    const { stdin, lastFrame } = await renderPicker();
    expect(lastFrame()).toContain(PICKER);
    // The id was free when it was asked about, and a writer took it before the new session claimed it.
    beforeClaim = () => holdBy(HELD_ID);

    await press(stdin, '\r');
    expect(created).toHaveLength(2);

    // The previous session is open again, under its own id, with the store's words in its transcript.
    expect(created[0]!.stop).toHaveBeenCalledTimes(1);
    expect(createChannel).toHaveBeenCalledTimes(3);
    expect(createChannel).toHaveBeenNthCalledWith(2, HELD_ID);
    expect(createChannel).toHaveBeenNthCalledWith(3, CURRENT_ID);
    expect(saidIn(created[1]!)).toContain(`pid ${OTHER_PID}`);
    expect(lastFrame()).not.toContain('Session switch failed');
    expect(lastFrame()).not.toContain('Press Enter to retry');
  });
});
