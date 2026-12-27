// @vitest-environment jsdom

/**
 * While the host has the client observe, `SessionSurface` renders read-only: the conversation and its
 * work stay visible, every control that changes the session or its work is absent. `drive` and a role
 * the host has not answered yet (`null`) render every control.
 */

import { render } from '../../testing/product-provider.js';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { SessionSurface } from '../SessionSurface.js';

import type { IExecutionWorkspaceEntry } from '@robota-sdk/agent-interface/execution';
import type { IWsSessionState } from '../../hooks/useSessionClient.js';

const original = Element.prototype.scrollIntoView;
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterAll(() => {
  Element.prototype.scrollIntoView = original;
});
afterEach(cleanup);

it('keeps browser file selections across a composer remount until driving access is lost', () => {
  const surface = (overrides: Record<string, unknown> = {}) => (
    <SessionSurface
      state={state({ role: 'drive', sessionReady: true, ...overrides })}
      browserTextAttachments
      sessionBoundComposer
    />
  );
  const { container, rerender } = render(surface());
  const fileInput = container.querySelector('input[type=file]');
  if (fileInput === null) throw new Error('Missing file input');
  fireEvent.change(fileInput, { target: { files: [new File(['notes'], 'retained.txt')] } });
  expect(screen.getByText('retained.txt')).toBeTruthy();

  rerender(surface({ sessionStatus: status({ setupRequired: true }) }));
  expect(screen.queryByRole('textbox', { name: 'message' })).toBeNull();
  rerender(surface());
  expect(screen.getByText('retained.txt')).toBeTruthy();

  rerender(surface({ role: 'observe' }));
  expect(screen.queryByText('retained.txt')).toBeNull();
  rerender(surface());
  expect(screen.queryByText('retained.txt')).toBeNull();
});

describe('Desktop workspace', () => {
  const desktop = (overrides: Partial<IWsSessionState> = {}) => (
    <SessionSurface surface="app" state={state({ role: 'drive', ...overrides })} />
  );

  function expectTaskLabels(container: HTMLElement): void {
    const labels = Array.from(container.querySelectorAll('[title], [aria-label], [aria-description]'))
      .flatMap((element) =>
        ['title', 'aria-label', 'aria-description'].map((attribute) => element.getAttribute(attribute)),
      );
    expect([container.textContent, ...labels].join(' ')).not.toMatch(/connect|host runtime/iu);
    expect(screen.getByRole('banner').querySelector('.status-glow')).toBeNull();
  }

  it('welcomes a first task and keeps transport status out of a working chat', () => {
    const { container, rerender } = render(desktop({ messages: [] }));
    expect(screen.getByRole('main').textContent).toContain('Describe a task or ask a question.');
    expect(screen.getByRole('banner').dataset.status).toBe('connected');
    expectTaskLabels(container);
    rerender(desktop({ isThinking: true }));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expectTaskLabels(container);
  });

  it.each([true, false])('describes opening the chat with sidebar open = %s', (sessionSidebarOpen) => {
    const opening = { openingChat: true, sessionReady: false, sessionSidebarOpen };
    const { container, rerender } = render(desktop({ ...opening, status: 'connecting' }));
    expectTaskLabels(container);
    rerender(desktop());
    rerender(desktop({ ...opening, status: 'disconnected' }));
    expect(screen.getByText('Opening chat…')).toBeTruthy();
    expect(screen.getByRole('banner').dataset.status).toBe('disconnected');
    expectTaskLabels(container);
    for (const name of ['New session', 'Attach files', 'model: m']) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name });
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('Opening chat…');
    }
  });

  it('still offers an explicit recovery action for a host that needs it', () => {
    const restart = vi.fn(async () => {});
    render(
      <SessionSurface
        surface="app"
        state={state({ status: 'disconnected', connectionLost: true })}
        onReconnect={restart}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(restart).toHaveBeenCalledOnce();
  });
});

describe('Hosted chat opening', () => {
  afterEach(() => window.localStorage.clear());

  it('holds the previous draft read-only until the intended chat is confirmed', () => {
    window.localStorage.setItem('test-product.draft.s2', 'A draft for the destination');
    const send = vi.fn();
    const surface = (overrides: Record<string, unknown> = {}) => (
      <SessionSurface
        surface="web"
        state={state({ role: 'drive', sessionReady: true, send, ...overrides })}
        onHostedRetry={() => undefined}
      />
    );
    const { rerender } = render(surface());
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'message' });
    fireEvent.change(input, { target: { value: 'A draft for the previous chat' } });

    rerender(surface({ sessionReady: false, openingChat: true }));
    expect(screen.getByText('Opening chat…')).toBeTruthy();
    expect(screen.queryByText(/reconnecting/iu)).toBeNull();
    expect(input.readOnly).toBe(true);
    fireEvent.change(input, { target: { value: 'Attempted text during navigation' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('A draft for the previous chat');
    expect(send).not.toHaveBeenCalled();

    rerender(surface({ sessionStatus: status({ sessionId: 's2' }) }));
    expect(input.readOnly).toBe(false);
    expect(input.value).toBe('A draft for the destination');
    expect(screen.queryByText('Opening chat…')).toBeNull();
    fireEvent.change(input, { target: { value: 'Edit only the destination draft' } });

    rerender(surface());
    expect(input.value).toBe('A draft for the previous chat');
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the same chat draft editable during an ordinary hosted reconnect', () => {
    const retry = vi.fn();
    const { rerender } = render(
      <SessionSurface
        surface="web"
        state={state({ role: 'drive', sessionReady: true })}
        onHostedRetry={retry}
      />,
    );
    rerender(
      <SessionSurface
        surface="web"
        state={state({ role: 'drive', status: 'connecting', sessionReady: false })}
        onHostedRetry={retry}
      />,
    );
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'message' });
    expect(screen.getByText(/reconnecting to your personal agent/iu)).toBeTruthy();
    expect(screen.queryByText('Opening chat…')).toBeNull();
    expect(input.readOnly).toBe(false);
    fireEvent.change(input, { target: { value: 'Keep editing this chat' } });
    expect(input.value).toBe('Keep editing this chat');
  });
});

function entry(overrides: Partial<IExecutionWorkspaceEntry>): IExecutionWorkspaceEntry {
  return {
    id: 'task:agent_1',
    sourceId: 'agent_1',
    kind: 'background_task',
    origin: { kind: 'tool_call', sessionId: 'session_1' },
    status: 'running',
    title: 'Review the auth module',
    unread: false,
    attention: 'none',
    visibility: 'default',
    updatedAt: '2026-05-09T00:00:00.000Z',
    controls: ['select', 'cancel', 'attach', 'send'],
    resumeSessionId: 'fork-1',
    state: 'working',
    ...overrides,
  };
}

/** A complete enough status that the composer's status row never reads through an undefined field. */
function status(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    sessionId: 's1',
    model: 'm',
    permissionMode: 'default',
    effort: 'auto',
    context: { usedPercentage: 0, usedTokens: 0, maxTokens: 100, remainingPercentage: 100 },
    goal: null,
    ...extra,
  };
}

const goal = {
  id: 'goal_1',
  objective: 'Ship the release',
  status: 'active',
  iterations: 1,
  maxIterations: 5,
};

function state(overrides: Record<string, unknown> = {}): IWsSessionState {
  return {
    status: 'connected',
    connectionLost: false,
    role: null,
    messages: [{ id: 'm1', role: 'user', content: 'hello' }],
    activeTools: [],
    streamingText: '',
    isThinking: false,
    executionWorkspace: { entries: [entry({})] },
    openEntryId: null,
    sessionName: null,
    ownDriverId: null,
    commandCatalog: null,
    sessionStatus: status({ goal }),
    sessionListing: {
      currentSessionId: 's1',
      sessions: [
        {
          id: 's1',
          cwd: '/w',
          updatedAt: '2026-09-26T00:00:00.000Z',
          messageCount: 1,
          preview: 'one',
          title: 'one',
        },
      ],
    },
    sessionsError: null,
    requestSessions: () => {},
    switchSession: () => {},
    newSession: () => {},
    sessionSidebarOpen: true,
    setSessionSidebarOpen: () => {},
    send: () => {},
    pendingPrompts: [],
    queuedPrompt: null,
    answerPermission: () => {},
    answerAsk: () => {},
    sessionNotices: [],
    dismissSessionNotice: () => {},
    scheduledTasks: [
      {
        id: 'sched_1',
        kind: 'scheduled',
        label: 'Scheduled: check the build',
        status: 'sleeping',
        mode: 'background',
        parentSessionId: 'session-1',
        depth: 0,
        cwd: '/repo',
        updatedAt: '2026-05-01T00:00:00.000Z',
        unread: false,
        schedule: { cronExpression: '0 9 * * 1-5', agentInstruction: 'check the build' },
      },
    ],
    pauseSchedule: () => {},
    resumeSchedule: () => {},
    deleteSchedule: () => {},
    openExecutionDetail: () => {},
    closeExecutionDetail: () => {},
    loadMoreExecutionDetail: () => {},
    executionDetailStatus: 'ready',
    executionDetailRecords: [],
    executionDetailError: null,
    executionDetailComplete: true,
    ...overrides,
  } as unknown as IWsSessionState;
}

const CONTROLS = [
  'Stop goal',
  'Cancel goal',
  'Pause',
  'Resume',
  'Delete…',
  'Stop',
  'Send to fork',
  'Continue as session',
];

it.each([false, true])(
  'uses the matching queue contract when session-bound composer is %s',
  (sessionBoundComposer) => {
    const send = vi.fn();
    render(
      <SessionSurface
        sessionBoundComposer={sessionBoundComposer}
        state={state({
          send,
          queuedPrompt: { text: 'Waiting question', count: 1, revision: 'queue-v1' },
        })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Remove$/u }));
    expect(send).toHaveBeenCalledWith(
      sessionBoundComposer
        ? { type: 'cancel-queue', sessionId: 's1', pendingRevision: 'queue-v1' }
        : { type: 'cancel-queue' },
    );
  },
);

describe('SessionSurface model settings', () => {
  it('routes the active model menu to the host settings without listing unrelated models', () => {
    const onOpenModelSettings = vi.fn();
    const requestModelList = vi.fn();
    const openSettings = vi.fn();
    const value = state({
      sessionStatus: status({ model: 'active-model' }),
      requestModelList,
      openSettings,
      modelList: {
        currentModel: 'external-model',
        currentProfile: 'generic',
        groups: [
          {
            profileName: 'generic',
            providerLabel: 'Generic',
            models: [{ id: 'external-model', label: 'Unrelated model' }],
          },
        ],
      },
    });
    const wrapper = render(
      <SessionSurface state={value} onOpenModelSettings={onOpenModelSettings} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'model: active-model' }));
    expect(screen.queryByRole('menuitemradio', { name: 'Unrelated model' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Manage providers…' }));
    expect(onOpenModelSettings).toHaveBeenCalledOnce();
    expect(requestModelList).not.toHaveBeenCalled();
    expect(openSettings).not.toHaveBeenCalled();

    wrapper.rerender(<SessionSurface state={value} />);
    fireEvent.click(screen.getByRole('button', { name: 'model: active-model' }));
    expect(requestModelList).toHaveBeenCalledOnce();
    expect(screen.getByRole('menuitemradio', { name: 'Unrelated model' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Manage providers…' }));
    expect(openSettings).toHaveBeenCalledWith('providers');
  });
});

function presentControls(): string[] {
  return CONTROLS.filter(
    (name) =>
      screen.queryAllByRole('button', { name: new RegExp(`^${name}`, 'u') }).length > 0 ||
      screen.queryByLabelText(name) !== null,
  );
}

describe('SessionSurface read-only presentation', () => {
  it.each([['observe' as const]])('%s hides every control that changes the session', (role) => {
    render(<SessionSurface state={state({ role })} personalUsageEnabled />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Read-only: you are watching this session.').getAttribute('role')).toBe(
      'status',
    );
    expect(screen.queryByLabelText('Sessions')).toBeNull();
    expect(screen.queryByLabelText('Show sessions')).toBeNull();
    expect(screen.queryByLabelText('Settings')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New session' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Usage' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Project' })).toBeTruthy();
    // The work and the goal are still shown.
    expect(screen.getAllByText('Ship the release').length).toBeGreaterThan(0);
    expect(screen.getByText('Review the auth module')).toBeTruthy();
    expect(screen.getByText('check the build')).toBeTruthy();
    expect(presentControls()).toEqual([]);
  });

  it('compares the current group and opens one result without granting an observer control', () => {
    const group = entry({
      kind: 'background_group',
      id: 'group:g',
      sourceId: 'g',
      title: 'Compare',
      controls: ['select'],
    });
    const first = entry({
      groupId: group.id,
      title: 'Plan',
      status: 'completed',
      state: 'completed',
      preview: 'Build a small index',
      currentAction: 'A previous tool failed',
      deniedToolCalls: 1,
      controls: ['select'],
    });
    const second = entry({
      groupId: group.id,
      id: 'task:b',
      sourceId: 'b',
      title: 'Explore',
      status: 'failed',
      state: 'failed',
      preview: 'Missing file',
      controls: ['select'],
    });
    const other = entry({ groupId: 'group:other', id: 'task:c', title: 'Other plan' });
    const open = vi.fn();
    const show = (selected: string, entries: IExecutionWorkspaceEntry[]) => (
      <SessionSurface
        state={state({
          role: 'observe',
          executionWorkspace: { entries },
          openEntryId: selected,
          openExecutionDetail: open,
        })}
      />
    );
    const all = [group, first, second, other];
    const { rerender } = render(show(group.id, all));
    const comparison = () => within(screen.getByRole('region', { name: 'Compare results' }));
    expect(comparison().getByText('Needs permission')).toBeTruthy();
    expect(comparison().getByText('Build a small index')).toBeTruthy();
    expect(comparison().getByText('Missing file')).toBeTruthy();
    expect(comparison().queryByText('Other plan')).toBeNull();
    fireEvent.click(comparison().getByRole('button', { name: /Plan/u }));
    expect(open).toHaveBeenCalledWith(first.id);
    rerender(show(first.id, all));
    fireEvent.click(screen.getByRole('button', { name: 'Back to group' }));
    expect(open).toHaveBeenLastCalledWith(group.id);
    rerender(show(group.id, [group, { ...second, controls: [] }]));
    expect(comparison().queryByText('Build a small index')).toBeNull();
    expect(
      comparison()
        .queryByRole('button', { name: /Explore/u })
        ?.hasAttribute('disabled'),
    ).toBe(true);
    rerender(show(first.id, [first]));
    expect(screen.queryByRole('button', { name: 'Back to group' })).toBeNull();
    expect(presentControls()).toEqual([]);
  });

  it("an observer's open execution detail has no Stop, Send or Continue", () => {
    const running = entry({});
    const ended = entry({
      id: 'task:agent_2',
      sourceId: 'agent_2',
      title: 'Ended fork',
      status: 'completed',
      controls: ['select', 'close', 'attach'],
    });
    for (const open of [running, ended]) {
      render(
        <SessionSurface
          state={state({
            role: 'observe',
            executionWorkspace: { entries: [running, ended] },
            openEntryId: open.id,
          })}
        />,
      );
      expect(screen.getByRole('dialog', { name: open.title })).toBeTruthy();
      expect(presentControls()).toEqual([]);
      expect(screen.queryByLabelText('Message the fork')).toBeNull();
      cleanup();
    }
  });

  it('an observer is not offered the provider setup action', () => {
    render(
      <SessionSurface
        state={state({ role: 'observe', sessionStatus: status({ setupRequired: true }) })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Set up provider' })).toBeNull();
    expect(screen.getByRole('main', { name: 'Conversation' })).toBeTruthy();
  });

  it.each([['drive' as const], [null]])('%s renders the controls', (role) => {
    render(<SessionSurface state={state({ role })} personalUsageEnabled />);
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.queryByText('Read-only: you are watching this session.')).toBeNull();
    expect(screen.getByLabelText('Sessions')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Usage' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop goal' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel goal' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Stop Review/u })).toBeTruthy();
  });

  it.each([['drive' as const], [null]])(
    '%s keeps Send in an open fork and Set up provider',
    (role) => {
      render(<SessionSurface state={state({ role, openEntryId: 'task:agent_1' })} />);
      expect(screen.getByLabelText('Message the fork')).toBeTruthy();
      cleanup();
      render(
        <SessionSurface state={state({ role, sessionStatus: status({ setupRequired: true }) })} />,
      );
      expect(screen.getByRole('button', { name: 'Set up provider' })).toBeTruthy();
    },
  );
});
