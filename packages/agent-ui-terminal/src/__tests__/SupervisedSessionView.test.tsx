import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScreenReaderProvider } from '../screen-reader-context.js';
import SupervisedSessionView, { type ISupervisedViewRow } from '../SupervisedSessionView.js';
import { driveClock, mount, passTime, press, settle } from './helpers/ink-input.js';

const FIRST: ISupervisedViewRow = {
  id: '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4',
  liveness: 'alive',
  control: 'available',
  activity: 'working',
  generation: 'firstGenerationValue01',
};
const SECOND: ISupervisedViewRow = {
  id: 'fe2c7f72-ecb3-4a05-9bb1-2563ec80e615',
  liveness: 'dead',
  control: 'unavailable',
  activity: 'unknown',
};
const THIRD: ISupervisedViewRow = {
  id: '4fa26e15-b17d-4908-afed-a156f8a8a17c',
  liveness: 'alive',
  control: 'available',
  activity: 'idle',
  generation: 'thirdGenerationValue01',
};

const QUESTION = {
  folder: '/work/repo',
  loads: [
    'Project sources (metadata only; content not read):',
    '  [file] state/settings.json — settings',
  ],
};

type TView = Awaited<ReturnType<typeof mount>>;

/** Gives the terminal a view is on another size, as dragging its window does. */
async function resize(
  view: TView,
  size: { readonly columns?: number; readonly rows?: number },
): Promise<void> {
  await settle(() => {
    for (const [side, value] of Object.entries(size))
      Object.defineProperty(view.stdout, side, { value, configurable: true });
    view.stdout.emit('resize');
  });
}

/** Mounts a view and makes its terminal `columns` wide. */
async function mountNarrow(columns: number, tree: React.ReactElement): Promise<TView> {
  const view = await mount(tree);
  await resize(view, { columns });
  return view;
}

describe('supervised session view', () => {
  beforeEach(driveClock);

  it('shows a linked PR only while verified and opens it only on explicit keypress', async () => {
    const url = 'https://github.com/team/repo/pull/123';
    const onOpenPr = vi.fn(async () => undefined);
    const row = { ...FIRST, pr: { url, host: 'github.com', number: 123, kind: 'pull' as const } };
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [row]} onOpenPr={onOpenPr} />,
    );
    expect(view.lastFrame()).toContain('github.com #123');
    expect(view.lastFrame()).toContain(url);
    expect(onOpenPr).not.toHaveBeenCalled();
    await press(view.stdin, 'o');
    expect(onOpenPr).toHaveBeenCalledExactlyOnceWith(FIRST.id, url, FIRST.generation);
  });

  it('hides stale PR links and refuses open when discovery fails', async () => {
    const url = 'https://github.com/team/repo/pull/123';
    let fail = false;
    const onOpenPr = vi.fn(async () => undefined);
    const view = await mount(
      <SupervisedSessionView
        refreshMs={20}
        onOpenPr={onOpenPr}
        loadRows={async () => {
          if (fail) throw new Error('offline');
          return [
            { ...FIRST, pr: { url, host: 'github.com', number: 123, kind: 'pull' as const } },
          ];
        }}
      />,
    );
    expect(view.lastFrame()).toContain(url);
    fail = true;
    await passTime(20);
    expect(view.lastFrame()).toContain('discovery unavailable');
    expect(view.lastFrame()).not.toContain(url);
    await press(view.stdin, 'o');
    expect(onOpenPr).not.toHaveBeenCalled();
  });

  it('refreshes a replaced or cleared association without retaining the old URL', async () => {
    const first = 'https://github.com/team/repo/pull/123';
    const next = 'https://git.example.org/team/repo/-/merge_requests/24';
    let association: ISupervisedViewRow['pr'] = {
      url: first,
      host: 'github.com',
      number: 123,
      kind: 'pull',
    };
    const view = await mount(
      <SupervisedSessionView
        refreshMs={20}
        loadRows={async () => [{ ...FIRST, ...(association ? { pr: association } : {}) }]}
      />,
    );
    expect(view.lastFrame()).toContain(first);
    association = { url: next, host: 'git.example.org', number: 24, kind: 'merge-request' };
    await passTime(20);
    expect(view.lastFrame()).toContain(next);
    expect(view.lastFrame()).not.toContain(first);
    association = undefined;
    await passTime(20);
    expect(view.lastFrame()).not.toContain(next);
  });
  it('toggles verified directory grouping without losing selection or inventing unknown paths', async () => {
    const rows = [
      { ...FIRST, cwd: '/projects/alpha' },
      { ...THIRD, cwd: '/projects/beta' },
      SECOND,
    ];
    const view = await mount(<SupervisedSessionView loadRows={async () => rows} />);
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    expect(view.lastFrame()).not.toContain('/projects/alpha');
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Dir 1: alpha — /projects/alpha');
    expect(view.lastFrame()).toContain('Dir 2: beta — /projects/beta');
    expect(view.lastFrame()).toContain('Directory: unverified');
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'g');
    expect(view.lastFrame()).not.toContain('/projects/alpha');
    expect(view.lastFrame()).toContain('working:');
  });

  it('announces directory groups and their selection in screen-reader mode', async () => {
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView
          loadRows={async () => [{ ...FIRST, cwd: '/projects/alpha' }, SECOND]}
        />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Dir 1: alpha — /projects/alpha');
    expect(view.lastFrame()).toContain('Directory: unverified');
    expect(view.lastFrame()).toContain('Enter selection (1-2)');
    await press(view.stdin, '?');
    expect(view.lastFrame()).toContain('g Group state/dir');
  });

  it('keeps long directory headings within a narrow terminal viewport', async () => {
    const view = await mountNarrow(
      20,
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: `/projects/${'very-long-directory-name-'.repeat(8)}` },
        ]}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id.slice(0, 8)}`);
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Dir 1:');
    expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(24);
  });

  it('distinguishes directory groups with a shared prefix in a narrow terminal', async () => {
    const view = await mountNarrow(
      20,
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: '/projects/alpha' },
          { ...THIRD, cwd: '/projects/beta' },
        ]}
      />,
    );
    expect(view.lastFrame()).toContain('2 supervised');
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Dir 1: alpha');
    expect(view.lastFrame()).toContain('Dir 2: beta');
  });

  it('shows differing parent directories when project basenames match at 20 columns', async () => {
    const view = await mountNarrow(
      20,
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: '/projects/alpha/app' },
          { ...THIRD, cwd: '/projects/beta/app' },
        ]}
      />,
    );
    expect(view.lastFrame()).toContain('2 supervised');
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('alpha/app');
    expect(view.lastFrame()).toContain('beta/app');
  });

  it('fits its headings and its list to the terminal again when that is resized', async () => {
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: '/projects/alpha-very-long-parent/app' },
          { ...THIRD, cwd: '/projects/alpha-very-long-pardon/app' },
        ]}
      />,
    );
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('/projects/alpha-very-long-parent/app');
    expect(view.lastFrame()).not.toContain('more above');

    await resize(view, { columns: 20, rows: 8 });
    expect(view.lastFrame()).not.toContain('/projects/alpha-very-long-parent/app');
    expect(view.lastFrame()).toContain('ent/app');
    expect(view.lastFrame()).toContain('more above');

    await resize(view, { columns: 100, rows: 24 });
    expect(view.lastFrame()).toContain('/projects/alpha-very-long-parent/app');
    expect(view.lastFrame()).not.toContain('more above');
  });

  it('keeps the differing path portion visible when long parent names share a prefix', async () => {
    const view = await mountNarrow(
      20,
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: '/projects/alpha-very-long-parent/app' },
          { ...THIRD, cwd: '/projects/alpha-very-long-pardon/app' },
        ]}
      />,
    );
    expect(view.lastFrame()).toContain('2 supervised');
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('ent/app');
    expect(view.lastFrame()).toContain('don/app');
  });

  it('keeps the distinguishing wide character visible in a 20-column terminal', async () => {
    const view = await mountNarrow(
      20,
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: '/projects/あいうえおかきくけこ甲' },
          { ...THIRD, cwd: '/projects/あいうえおかきくけこ乙' },
        ]}
      />,
    );
    expect(view.lastFrame()).toContain('2 supervised');
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('甲');
    expect(view.lastFrame()).toContain('乙');
    expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(24);
  });

  it('escapes layout controls in verified directory headings', async () => {
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [{ ...FIRST, cwd: '/projects/line\nbreak/app' }]}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Dir 1:');
    expect(view.lastFrame()).toContain('line\\u{a}break/app');
    expect(view.lastFrame()).not.toContain('line\nbreak/app');
    expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(24);
  });

  it('clears a pending screen-reader number before directory regrouping', async () => {
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView
          loadRows={async () => [
            { ...FIRST, cwd: '/projects/z' },
            { ...THIRD, cwd: '/projects/a' },
          ]}
        />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, '1');
    expect(view.lastFrame()).toContain('Escape to cancel 1');
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Dir 1: projects/a');
    expect(view.lastFrame()).not.toContain('Escape to cancel 1');
    await press(view.stdin, '\r');
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
  });

  it('filters by an observed group without treating dead or unverified rows as idle', async () => {
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [FIRST, SECOND, THIRD]} stateFilter="idle" />,
    );
    expect(view.lastFrame()).toContain(`Selected ${THIRD.id}`);
    expect(view.lastFrame()).toContain('State: idle');
    expect(view.lastFrame()).not.toContain(FIRST.id);
    expect(view.lastFrame()).not.toContain(SECOND.id);
  });

  it('shows an observed loop eligibility countdown without changing idle into a process state', async () => {
    const nextLoopAt = new Date(Date.now() + 1_200).toISOString();
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [{ ...THIRD, nextLoopAt }]}
        stateFilter="idle"
        refreshMs={100}
      />,
    );
    await passTime(1_100);
    expect(view.lastFrame()).toContain('loop eligible in');
    expect(view.lastFrame()).toContain('activity idle');
    await passTime(100);
    expect(view.lastFrame()).toContain('loop eligible now');
    expect(view.lastFrame()).toContain('activity idle');
  });

  it('includes the loop eligibility label in screen-reader output', async () => {
    const nextLoopAt = new Date(Date.now() + 60_000).toISOString();
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView loadRows={async () => [{ ...THIRD, nextLoopAt }]} />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain('loop eligible in');
    expect(view.lastFrame()).toContain('activity idle');
  });

  it('never renders loaded rows without a selection', async () => {
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [{ ...THIRD, name: 'Morning review' }]} />,
    );
    expect(view.lastFrame()).toContain('Morning review');
    const withRows = view.frames.filter((frame) => frame.includes('Morning review'));
    expect(withRows.length).toBeGreaterThan(0);
    for (const frame of withRows) expect(frame).toContain(`Selected ${THIRD.id}`);
  });

  it('shows a verified human name while preserving the exact selected ID', async () => {
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [{ ...THIRD, name: 'Morning review' }]} />,
    );
    expect(view.lastFrame()).toContain('Morning review');
    expect(view.lastFrame()).toContain(`Selected ${THIRD.id}`);
    expect(view.lastFrame()).toContain('activity idle');
  });

  it('starts a new background session without closing the view', async () => {
    const start = vi.fn(async () => SECOND.id);
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [FIRST]} onStart={start} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'n');
    expect(start).toHaveBeenCalledTimes(1);
    expect(view.lastFrame()).toContain(`Started ${SECOND.id}`);
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, '?');
    expect(view.lastFrame()).toContain('n New session');
  });

  it('asks about a folder not trusted yet, and starts as the answer says', async () => {
    const start = vi.fn(async () => SECOND.id);
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [FIRST]}
        onStart={start}
        startTrustQuestion={async () => QUESTION}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'n');
    expect(view.lastFrame()).toContain('r Start Restricted');
    // It names the folder and what trusting it would load.
    expect(view.lastFrame()).toContain('Not trusted: /work/repo');
    expect(view.lastFrame()).toContain('state/settings.json');
    expect(start).not.toHaveBeenCalled();
    // n cancels: nothing starts.
    await press(view.stdin, 'n');
    expect(view.lastFrame()).not.toContain('r Start Restricted');
    expect(start).not.toHaveBeenCalled();
    await press(view.stdin, 'n');
    expect(view.lastFrame()).toContain('r Start Restricted');
    await press(view.stdin, 'r');
    expect(start).toHaveBeenLastCalledWith('restricted');
    expect(view.lastFrame()).toContain(`Started ${SECOND.id}`);
    await press(view.stdin, 'n');
    expect(view.lastFrame()).toContain('r Start Restricted');
    await press(view.stdin, 'y');
    expect(start).toHaveBeenLastCalledWith('trust');
  });

  it.each(['alpha-agent', 'beta-agent'] as const)(
    'shows the configured trust-status command when fitting a long question for %s',
    async (cliName) => {
      const loads = Array.from(
        { length: 32 },
        (_, index) => `  [absent] source-${index} — a source`,
      );
      const view = await mount(
        <SupervisedSessionView
          loadRows={async () => [FIRST]}
          onStart={async () => SECOND.id}
          startTrustQuestion={async () => ({ folder: '/work/repo', loads })}
          trustStatusCommand={`${cliName} trust status`}
        />,
      );
      expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
      await press(view.stdin, 'n');
      expect(view.lastFrame()).toContain('r Start Restricted');
      const frame = view.lastFrame() ?? '';
      const lines = frame.split('\n');
      expect(lines.length).toBeLessThanOrEqual(24);
      expect(lines).toContain('Not trusted: /work/repo');
      expect(lines).toContain('y Trust and start / r Start Restricted / n Cancel');
      expect(frame).toMatch(new RegExp(`… \\d+ more — see ${cliName} trust status`));
      expect(frame).toContain('source-0 — a source');
    },
  );

  it('cancels the trust question on Escape in screen-reader mode, and keeps the view open', async () => {
    const start = vi.fn(async () => SECOND.id);
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView
          loadRows={async () => [FIRST]}
          onStart={start}
          startTrustQuestion={async () => QUESTION}
        />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain(FIRST.id);
    await press(view.stdin, 'n');
    expect(view.lastFrame()).toContain('r Start Restricted');
    await press(view.stdin, '\u001b');
    expect(view.lastFrame()).not.toContain('r Start Restricted');
    expect(view.lastFrame()).toContain(FIRST.id);
    expect(start).not.toHaveBeenCalled();
  });

  it('starts at once where the folder needs no answer', async () => {
    const start = vi.fn(async () => SECOND.id);
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [FIRST]}
        onStart={start}
        startTrustQuestion={async () => undefined}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'n');
    expect(start).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(view.lastFrame()).not.toContain('r Start Restricted');
  });

  it('keeps stop cancellation separate from starting a session', async () => {
    const start = vi.fn(async () => SECOND.id);
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [FIRST]}
        onStart={start}
        onStop={async () => undefined}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await press(view.stdin, 'n');
    expect(view.lastFrame()).not.toContain('y Yes / n No');
    expect(start).not.toHaveBeenCalled();
  });

  it('can start from an empty view and hides private launch errors', async () => {
    const start = vi
      .fn()
      .mockRejectedValueOnce(new Error('/private/token-path'))
      .mockResolvedValueOnce(SECOND.id);
    const view = await mount(<SupervisedSessionView loadRows={async () => []} onStart={start} />);
    expect(view.lastFrame()).toContain('No supervised sessions');
    await press(view.stdin, 'n');
    expect(view.lastFrame()).toContain('Start failed');
    expect(view.lastFrame()).not.toContain('/private/token-path');
    await press(view.stdin, 'n');
    expect(view.lastFrame()).toContain(`Started ${SECOND.id}`);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('does not stop a row that leaves the selected state while confirmation is open', async () => {
    let finishRefresh: ((rows: readonly ISupervisedViewRow[]) => void) | undefined;
    const refresh = new Promise<readonly ISupervisedViewRow[]>((resolve) => {
      finishRefresh = resolve;
    });
    const loadRows = vi
      .fn()
      .mockResolvedValueOnce([THIRD])
      .mockImplementation(() => refresh);
    const stop = vi.fn(async () => undefined);
    const view = await mount(
      <SupervisedSessionView
        loadRows={loadRows}
        onStop={stop}
        stateFilter="idle"
        refreshMs={100}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${THIRD.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await passTime(100);
    expect(loadRows).toHaveBeenCalledTimes(2);
    await settle(() => finishRefresh?.([{ ...THIRD, activity: 'working' }]));
    expect(view.lastFrame()).toContain('0 supervised session(s)');
    await press(view.stdin, 'y');
    expect(view.lastFrame()).toContain('cannot be stopped');
    expect(stop).not.toHaveBeenCalled();
  });

  it('lists every active key in help even in a narrow, crowded terminal', async () => {
    const rows = Array.from({ length: 18 }, (_, index) => ({
      ...FIRST,
      id: `8bf9bc27-d773-4e88-b88f-${String(index).padStart(12, '0')}`,
    }));
    const view = await mountNarrow(
      20,
      <SupervisedSessionView
        loadRows={async () => rows}
        onStart={async () => SECOND.id}
        onAttach={vi.fn()}
        onOpenPr={async () => undefined}
      />,
    );
    expect(view.lastFrame()).toContain('18 supervised');
    await press(view.stdin, '?');
    expect(view.lastFrame()).toContain('Keys:');
    for (const key of [
      '↑/↓ Select',
      's Request stop',
      'g Group state/dir',
      'n New session',
      'a Attach (drive)',
      'p Peek (read only)',
      'o Open linked PR',
      'y Confirm',
      'n/Esc Cancel',
      'q/Esc/Ctrl+C Close',
      '? Toggle help',
    ]) {
      expect(view.lastFrame()).toContain(key);
    }
    expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(24);
  });

  it('announces an active directory filter without printing its path', async () => {
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [{ ...FIRST, cwd: '/private/project' }]}
        filteredByCwd
      />,
    );
    expect(view.lastFrame()).toContain(FIRST.id);
    expect(view.lastFrame()).toContain('Background sessions in selected directory');
    expect(view.lastFrame()).not.toContain('/private/project');
  });

  it('shows a navigable global background list without inventing completion or attach', async () => {
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [FIRST, SECOND]} refreshMs={100} />,
    );
    expect(view.lastFrame()).toContain(FIRST.id);
    expect(view.lastFrame()).toContain('working');
    expect(view.lastFrame()).toContain('dead');
    expect(view.lastFrame()).not.toMatch(/completed|failed|restartable|attach/i);
    await press(view.stdin, '\x1B[B');
    expect(view.lastFrame()).toContain(`Selected ${SECOND.id}`);
  });

  it('never overlaps refreshes and aborts an in-flight probe when closed', async () => {
    let resolveSecond: ((rows: readonly ISupervisedViewRow[]) => void) | undefined;
    const pending = new Promise<readonly ISupervisedViewRow[]>((resolve) => {
      resolveSecond = resolve;
    });
    const signals: AbortSignal[] = [];
    const loadRows = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
      return signals.length === 1 ? Promise.resolve([FIRST]) : pending;
    });
    const view = await mount(<SupervisedSessionView loadRows={loadRows} refreshMs={20} />);
    await passTime(20);
    expect(loadRows).toHaveBeenCalledTimes(2);
    await passTime(80);
    expect(loadRows).toHaveBeenCalledTimes(2);
    await press(view.stdin, 'q');
    expect(signals[1]?.aborted).toBe(true);
    await settle(() => resolveSecond?.([SECOND]));
    await passTime(40);
    expect(loadRows).toHaveBeenCalledTimes(2);
  });

  it('keeps the selected session when activity changes reorder the groups', async () => {
    // The reordering refresh is released only after the selection moved.
    let releaseReorder: ((rows: readonly ISupervisedViewRow[]) => void) | undefined;
    const reordered = new Promise<readonly ISupervisedViewRow[]>((resolve) => {
      releaseReorder = resolve;
    });
    const loadRows = vi
      .fn()
      .mockResolvedValueOnce([FIRST, SECOND])
      .mockImplementation(() => reordered);
    const view = await mount(<SupervisedSessionView loadRows={loadRows} refreshMs={20} />);
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, '\x1B[B');
    expect(view.lastFrame()).toContain(`Selected ${SECOND.id}`);
    await passTime(20);
    expect(loadRows).toHaveBeenCalledTimes(2);
    await settle(() =>
      releaseReorder?.([
        { ...FIRST, liveness: 'dead', control: 'unavailable', activity: 'unknown' },
        {
          ...SECOND,
          liveness: 'alive',
          control: 'available',
          activity: 'working',
          generation: 'secondGenerationValue1',
        },
      ]),
    );
    // The reordered list itself: SECOND listed under `working:`, FIRST under `dead:`.
    const rowLine = (lines: readonly string[], id: string): number =>
      lines.findIndex((line) => line.includes(id) && !line.startsWith('Selected'));
    const lines = (view.lastFrame() ?? '').split('\n');
    const working = lines.indexOf('working:');
    const dead = lines.indexOf('dead:');
    expect(working).toBeGreaterThanOrEqual(0);
    expect(rowLine(lines, SECOND.id)).toBe(working + 1);
    expect(rowLine(lines, FIRST.id)).toBe(dead + 1);
    expect(view.lastFrame()).toContain(`Selected ${SECOND.id}`);
  });

  it('uses spoken state words and numbered selection in screen-reader mode', async () => {
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView loadRows={async () => [FIRST, SECOND]} refreshMs={100} />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain('1.');
    expect(view.lastFrame()).toContain('working');
    expect(view.lastFrame()).toContain('dead');
    expect(view.lastFrame()).toContain('Enter selection (1-2)');
    await press(view.stdin, '?');
    expect(view.lastFrame()).toContain('Number+Enter Select');
    expect(view.lastFrame()).not.toContain('↑/↓ Select');
    // Typed fast: Enter arrives before the digit is rendered.
    await settle(() => {
      view.stdin.write('2');
      view.stdin.write('\r');
    });
    expect(view.lastFrame()).toContain(`Selected ${SECOND.id}`);
    await settle(() => {
      view.stdin.write('1');
      view.stdin.write('\r');
    });
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
  });

  it('keeps grouped rows and controls within a 24-line terminal', async () => {
    const activities = ['needs-input', 'working', 'idle', 'unknown'] as const;
    const rows: ISupervisedViewRow[] = Array.from({ length: 17 }, (_, index) => ({
      id: `8bf9bc27-d773-4e88-b88f-${String(index).padStart(12, '0')}`,
      liveness: index === 16 ? 'dead' : 'alive',
      control: index === 15 ? 'unavailable' : 'available',
      activity: activities[index % activities.length]!,
    }));
    const view = await mount(<SupervisedSessionView loadRows={async () => rows} refreshMs={100} />);
    expect(view.lastFrame()).toContain('17 supervised session(s)');
    const frame = view.lastFrame() ?? '';
    expect(frame.split('\n').length).toBeLessThanOrEqual(24);
    expect(frame).toContain('more below');
    expect(frame).toContain('↑↓ Navigate');
  });

  it('keeps stop confirmation and controls visible in a narrow 24-line terminal', async () => {
    const rows: ISupervisedViewRow[] = Array.from({ length: 22 }, (_, index) => ({
      ...FIRST,
      id: `8bf9bc27-d773-4e88-b88f-${String(index).padStart(12, '0')}`,
    }));
    const view = await mountNarrow(
      40,
      <SupervisedSessionView loadRows={async () => rows} onStop={async () => undefined} />,
    );
    expect(view.lastFrame()).toContain('Selected');
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('Stop …00000000?');
    expect(view.lastFrame()).toContain('y Yes / n No');
    const frame = view.lastFrame() ?? '';
    expect(frame.split('\n').length).toBeLessThanOrEqual(24);
    expect(frame).toContain('Confirm stop or cancel before closing.');
  });

  it('identifies the selected stop target even at 20 columns with matching UUID prefixes', async () => {
    const similar = { ...FIRST, id: `${FIRST.id.slice(0, -8)}ffffffff` };
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [FIRST, similar]}
        onStop={async () => undefined}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, '\x1B[B');
    expect(view.lastFrame()).toContain(`Selected ${similar.id}`);
    await resize(view, { columns: 20 });
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('Stop …ffffffff?');
    expect(view.lastFrame()).toContain('y Yes / n No');
    expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(24);
  });

  it('requires confirmation and stops only the selected owner-controllable row', async () => {
    let finishStop: (() => void) | undefined;
    const stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve;
        }),
    );
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [FIRST, SECOND]} onStop={stop} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    expect(stop).not.toHaveBeenCalled();
    await press(view.stdin, 'n');
    expect(stop).not.toHaveBeenCalled();
    expect(view.lastFrame()).not.toContain('y Yes / n No');
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await press(view.stdin, 'y');
    expect(stop).toHaveBeenCalledExactlyOnceWith(FIRST.id, FIRST.generation);
    expect(view.lastFrame()).toContain('Stop in progress; wait for result.');
    expect(view.lastFrame()).not.toContain('q/Esc Close');
    // Closing the view ends its frames, so the one still shown says that the key did not close it.
    for (const closeKey of ['q', '\x1B', '\x03']) {
      await press(view.stdin, closeKey);
      expect(view.lastFrame()).toContain('Stopping');
    }
    await settle(() => finishStop?.());
    expect(view.lastFrame()).toContain(`Stopped ${FIRST.id}`);
  });

  it('refuses a stop when polling removes control while confirmation is open', async () => {
    let finishRefresh: ((rows: readonly ISupervisedViewRow[]) => void) | undefined;
    const refresh = new Promise<readonly ISupervisedViewRow[]>((resolve) => {
      finishRefresh = resolve;
    });
    const loadRows = vi
      .fn()
      .mockResolvedValueOnce([FIRST])
      .mockImplementation(() => refresh);
    const stop = vi.fn(async () => undefined);
    const view = await mount(
      <SupervisedSessionView loadRows={loadRows} onStop={stop} refreshMs={100} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await passTime(100);
    expect(loadRows).toHaveBeenCalledTimes(2);
    await settle(() =>
      finishRefresh?.([{ ...FIRST, control: 'unavailable', activity: 'unknown' }]),
    );
    expect(view.lastFrame()).toContain('control unavailable');
    await press(view.stdin, 'y');
    expect(view.lastFrame()).toContain('cannot be stopped');
    expect(stop).not.toHaveBeenCalled();
  });

  it('never offers stop for unavailable rows and leaves failures visible', async () => {
    const stop = vi.fn(async () => {
      throw new Error('private path must not be shown');
    });
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [FIRST, SECOND]} onStop={stop} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, '\x1B[B');
    expect(view.lastFrame()).toContain(`Selected ${SECOND.id}`);
    await press(view.stdin, 's');
    expect(stop).not.toHaveBeenCalled();
    expect(view.lastFrame()).toContain('cannot be stopped');
    await press(view.stdin, '\x1B[A');
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await press(view.stdin, 'y');
    expect(view.lastFrame()).toContain('Stop failed');
    expect(view.lastFrame()).toContain(FIRST.id);
    expect(view.lastFrame()).not.toContain('private path');
  });

  it('selects when a typed number and Enter arrive in one input chunk', async () => {
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView loadRows={async () => [FIRST, THIRD]} />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, '2\r');
    expect(view.lastFrame()).toContain(`Selected ${THIRD.id}`);
  });

  it('uses the same confirmed stop action after screen-reader selection', async () => {
    const stop = vi.fn(async () => undefined);
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView loadRows={async () => [FIRST, SECOND, THIRD]} onStop={stop} />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await settle(() => {
      view.stdin.write('2');
      view.stdin.write('\r');
    });
    expect(view.lastFrame()).toContain(`Selected ${THIRD.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain(`Stop ${THIRD.id}?`);
    expect(view.lastFrame()).not.toContain('Enter selection');
    await press(view.stdin, 'y');
    expect(stop).toHaveBeenCalledExactlyOnceWith(THIRD.id, THIRD.generation);
  });
  it('refuses a stop when the session restarts under the same id while confirmation is open', async () => {
    let finishRefresh: ((rows: readonly ISupervisedViewRow[]) => void) | undefined;
    const refresh = new Promise<readonly ISupervisedViewRow[]>((resolve) => {
      finishRefresh = resolve;
    });
    const loadRows = vi
      .fn()
      .mockResolvedValueOnce([FIRST])
      .mockImplementation(() => refresh);
    const stop = vi.fn(async () => undefined);
    const view = await mount(
      <SupervisedSessionView loadRows={loadRows} onStop={stop} refreshMs={100} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await passTime(100);
    expect(loadRows).toHaveBeenCalledTimes(2);
    await settle(() => finishRefresh?.([{ ...FIRST, generation: 'restartedGeneration001' }]));
    await passTime(100);
    expect(loadRows).toHaveBeenCalledTimes(3);
    await press(view.stdin, 'y');
    expect(view.lastFrame()).toContain('cannot be stopped');
    expect(stop).not.toHaveBeenCalled();
  });

  it('never offers stop or PR open for a row without a verified generation', async () => {
    const stop = vi.fn(async () => undefined);
    const onOpenPr = vi.fn(async () => undefined);
    const { generation: _generation, ...unbound } = FIRST;
    const row: ISupervisedViewRow = {
      ...unbound,
      name: 'Unbound name',
      pr: {
        url: 'https://github.com/team/repo/pull/9',
        host: 'github.com',
        number: 9,
        kind: 'pull',
      },
    };
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [row]} onStop={stop} onOpenPr={onOpenPr} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    expect(view.lastFrame()).toContain('unverified:');
    expect(view.lastFrame()).not.toContain('Unbound name');
    expect(view.lastFrame()).not.toContain('github.com');
    await press(view.stdin, 's');
    expect(view.lastFrame()).toContain('cannot be stopped');
    expect(view.lastFrame()).not.toContain('y Yes / n No');
    await press(view.stdin, 'o');
    expect(view.lastFrame()).toContain('No verified PR link');
    expect(stop).not.toHaveBeenCalled();
    expect(onOpenPr).not.toHaveBeenCalled();
  });
  it('attaches or peeks at a verified row only after a confirmation bound to its generation', async () => {
    for (const [key, mode, wording] of [
      ['a', 'drive', 'drive (send prompts, answer its questions)'],
      ['p', 'observe', 'observe (read only)'],
    ] as const) {
      const onAttach = vi.fn();
      const view = await mount(
        <SupervisedSessionView loadRows={async () => [FIRST]} onAttach={onAttach} />,
      );
      expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
      expect(view.lastFrame()).toContain('a Attach');
      expect(view.lastFrame()).toContain('p Peek');
      await press(view.stdin, key);
      expect(view.lastFrame()).toContain(wording);
      expect(view.lastFrame()).toContain('y Yes / n No');
      await press(view.stdin, 'n');
      expect(view.lastFrame()).not.toContain('y Yes / n No');
      expect(onAttach).not.toHaveBeenCalled();
      await press(view.stdin, key);
      expect(view.lastFrame()).toContain('y Yes / n No');
      await press(view.stdin, 'y');
      expect(onAttach).toHaveBeenCalledExactlyOnceWith({
        id: FIRST.id,
        generation: FIRST.generation,
        mode,
        groupByDirectory: false,
      });
    }
  });

  it('hands secure attach to its host without an extra confirmation', async () => {
    const onAttach = vi.fn();
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [FIRST]}
        onAttach={onAttach}
        attachWithoutConfirmation
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'p');
    expect(onAttach).toHaveBeenCalledExactlyOnceWith({
      id: FIRST.id,
      generation: FIRST.generation,
      mode: 'observe',
      groupByDirectory: false,
    });
  });

  it('hands a secure start to its host and leaves the view', async () => {
    const start = vi.fn(async () => 'new-id');
    const defer = vi.fn();
    const loadRows = vi.fn(async () => [FIRST]);
    const view = await mount(
      <SupervisedSessionView
        loadRows={loadRows}
        refreshMs={20}
        onStart={start}
        onDeferredStart={defer}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'n');
    expect(defer).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    // The view is gone: it reads no rows any more.
    loadRows.mockClear();
    await passTime(100);
    expect(loadRows).not.toHaveBeenCalled();
  });

  it('hands secure PR lookup to its host even when the public row has no PR', async () => {
    const deferred = vi.fn();
    const open = vi.fn(async () => {});
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [{ ...FIRST, pr: undefined }]}
        onOpenPr={open}
        onDeferredPr={deferred}
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'o');
    expect(deferred).toHaveBeenCalledExactlyOnceWith(FIRST.id, FIRST.generation);
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses an attach when the row restarts or leaves control while confirmation is open', async () => {
    for (const replacement of [
      { ...FIRST, generation: 'restartedGeneration001' },
      { ...FIRST, control: 'unavailable' as const, activity: 'unknown' as const },
    ]) {
      let finishRefresh: ((rows: readonly ISupervisedViewRow[]) => void) | undefined;
      const refresh = new Promise<readonly ISupervisedViewRow[]>((resolve) => {
        finishRefresh = resolve;
      });
      const loadRows = vi
        .fn()
        .mockResolvedValueOnce([FIRST])
        .mockImplementation(() => refresh);
      const onAttach = vi.fn();
      const view = await mount(
        <SupervisedSessionView loadRows={loadRows} onAttach={onAttach} refreshMs={100} />,
      );
      expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
      await press(view.stdin, 'a');
      expect(view.lastFrame()).toContain('y Yes / n No');
      await passTime(100);
      expect(loadRows).toHaveBeenCalledTimes(2);
      await settle(() => finishRefresh?.([replacement]));
      await passTime(100);
      expect(loadRows).toHaveBeenCalledTimes(3);
      await press(view.stdin, 'y');
      expect(view.lastFrame()).toContain('cannot be attached to');
      expect(onAttach).not.toHaveBeenCalled();
    }
  });

  it('never offers attach or peek on dead, unknown or unverified rows', async () => {
    const { generation: _generation, ...unbound } = FIRST;
    for (const row of [
      SECOND,
      {
        ...FIRST,
        liveness: 'unknown' as const,
        control: 'unavailable' as const,
        activity: 'unknown' as const,
      },
      unbound,
    ]) {
      const onAttach = vi.fn();
      const view = await mount(
        <SupervisedSessionView loadRows={async () => [row]} onAttach={onAttach} />,
      );
      expect(view.lastFrame()).toContain(`Selected ${row.id}`);
      expect(view.lastFrame()).not.toContain('a Attach');
      expect(view.lastFrame()).not.toContain('p Peek');
      for (const key of ['a', 'p']) {
        await press(view.stdin, key);
        expect(view.lastFrame()).toContain('cannot be attached to');
        expect(view.lastFrame()).not.toContain('y Yes / n No');
      }
      expect(onAttach).not.toHaveBeenCalled();
    }
  });

  it('names the whole session id and the role in screen-reader mode', async () => {
    const onAttach = vi.fn();
    const view = await mount(
      <ScreenReaderProvider enabled>
        <SupervisedSessionView loadRows={async () => [FIRST]} onAttach={onAttach} />
      </ScreenReaderProvider>,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    expect(view.lastFrame()).toContain('a Attach; p Peek;');
    await press(view.stdin, 'p');
    expect(view.lastFrame()).toContain(`Peek at ${FIRST.id} to observe (read only)? y Yes / n No`);
  });
  it('reopens on the row and grouping it was left with', async () => {
    const view = await mount(
      <SupervisedSessionView
        loadRows={async () => [
          { ...FIRST, cwd: '/projects/alpha' },
          { ...THIRD, cwd: '/projects/beta' },
        ]}
        initialSelectedId={THIRD.id}
        initialGroupByDirectory
      />,
    );
    expect(view.lastFrame()).toContain(`Selected ${THIRD.id}`);
    expect(view.lastFrame()).toContain('Dir 1: alpha — /projects/alpha');
  });

  it('hands back the grouping with a confirmed attach', async () => {
    const onAttach = vi.fn();
    const view = await mount(
      <SupervisedSessionView loadRows={async () => [FIRST]} onAttach={onAttach} />,
    );
    expect(view.lastFrame()).toContain(`Selected ${FIRST.id}`);
    await press(view.stdin, 'g');
    expect(view.lastFrame()).toContain('Directory: unverified');
    await press(view.stdin, 'p');
    expect(view.lastFrame()).toContain('y Yes / n No');
    await press(view.stdin, 'y');
    expect(onAttach).toHaveBeenCalledExactlyOnceWith({
      id: FIRST.id,
      generation: FIRST.generation,
      mode: 'observe',
      groupByDirectory: true,
    });
  });
});
