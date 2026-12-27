// @vitest-environment jsdom
import { render } from '../../testing/product-provider.js';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionSidebar, SessionSidebarRail } from '../SessionSidebar.js';

import type { IWsSessionState, TSessionListing } from '../../hooks/session-client-types.js';

/**
 * A host that keeps several sessions live says which rows run now and how many clients are
 * on each. The count on this surface's own row leaves this surface out: it reads "others".
 */

function row(
  id: string,
  preview: string,
  extra: Pick<TSessionListing['sessions'][number], 'live' | 'clients' | 'activity'> = {},
  updatedAt = '2026-09-26T00:00:00.000Z',
) {
  // `title` is what the row shows; `preview` is only the row's tooltip, so it is set to the same
  // text here for these count-focused tests.
  return { id, cwd: '/w', updatedAt, messageCount: 1, preview, title: preview, ...extra };
}

function sidebarState(
  listing: TSessionListing,
  overrides: Partial<IWsSessionState> = {},
): IWsSessionState {
  const state = {
    status: 'connected',
    sessionListing: listing,
    sessionsError: null,
    setSessionSidebarOpen: () => undefined,
    newSession: () => undefined,
    switchSession: () => undefined,
    openSettings: () => undefined,
    renameSessionInList: () => undefined,
    deleteSession: () => undefined,
    send: () => undefined,
    ...overrides,
  } as unknown as IWsSessionState;
  return state;
}

function renderSidebar(
  listing: TSessionListing,
  overrides: Partial<IWsSessionState> = {},
): IWsSessionState {
  const state = sidebarState(listing, overrides);
  render(<SessionSidebar state={state} />);
  return state;
}

// A row's "More" button is also named after its title ("More for <title>"), so a plain accessible-name
// match finds both; this picks the row button itself, never the "More" trigger beside it.
const sessionRow = (name: RegExp): HTMLElement => {
  const candidates = within(screen.getByRole('complementary', { name: 'Sessions' })).getAllByRole(
    'button',
    { name },
  );
  const found = candidates.find((el) => !(el.getAttribute('aria-label') ?? '').startsWith('More for'));
  if (!found) throw new Error(`no session row button matching ${String(name)}`);
  return found;
};

afterEach(cleanup);

describe('session attention', () => {
  const waiting = { live: true, activity: 'needs-input' } as const;
  const listing: TSessionListing = {
    currentSessionId: 'mine',
    sessions: [
      row('above', 'Draft review', waiting),
      row('mine', 'My session', { live: true, activity: 'working' }),
      row('idle', 'Notes', { live: true, activity: 'idle' }),
      row('below', 'Release review', waiting),
      row('saved', 'Stored', { live: false, activity: 'needs-input' }),
    ],
    unreadableSessionIds: [],
  };

  it('finds a reply inside the activity filter and lets the user choose it from the keyboard', () => {
    const switchSession = vi.fn();
    const send = vi.fn();
    renderSidebar({
      ...listing,
      sessions: [
        row('above', 'Draft review', waiting),
        { ...row('below', 'Release review', waiting), preview: 'Compile succeeded' },
        row('mine', 'Compile tools', { live: true, activity: 'working' }),
      ],
    }, { role: 'drive', switchSession, send });
    const search = screen.getByRole('searchbox', { name: 'Search sessions' });
    fireEvent.change(search, { target: { value: 'compile' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Waiting' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('2 waiting')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(sessionRow(/Release review/));
    expect(switchSession).not.toHaveBeenCalled();
    fireEvent.click(sessionRow(/Release review/));
    expect(switchSession).toHaveBeenCalledExactlyOnceWith('below');
    expect(send).not.toHaveBeenCalled();
  });

  it('refreshes a filtered view, keeps unreadable records and clears both filters', () => {
    const state = sidebarState({
      ...listing, unreadableSessionIds: ['unreadable'], lockedSessionCount: 1,
    }, { role: 'drive' });
    const { rerender } = render(<SessionSidebar state={state} />);
    const search = screen.getByRole('searchbox', { name: 'Search sessions' });
    fireEvent.change(search, { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Working' }));
    expect(sessionRow(/My session/)).toBeTruthy();
    const refreshed = {
      ...state.sessionListing,
      currentSessionId: 'mine',
      sessions: [row('mine', 'My session'), row('new', 'Design')],
      unreadableSessionIds: ['unreadable'],
    };
    rerender(<SessionSidebar state={{ ...state, sessionListing: refreshed }} />);
    expect(screen.getByText('No matching sessions')).toBeTruthy();
    expect(screen.getByText(/older session/)).toBeTruthy();
    expect(screen.getByText(/saved session is sealed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.queryByText('No matching sessions')).toBeNull();
    expect(screen.getByDisplayValue('')).toBe(search);
    expect(sessionRow(/Design/)).toBeTruthy();
    expect(sessionRow(/My session/)).toBeTruthy();
  });

  it('keeps authorship visible and drops activity filters when the listing is stale', () => {
    const state = sidebarState({
      ...listing,
      sessions: [
        ...listing.sessions,
        { ...row('other', 'Imported', waiting), authorship: 'unverified' },
      ],
    }, { role: 'drive' });
    const { rerender } = render(<SessionSidebar state={state} />);
    expect(within(sessionRow(/Imported/)).getByText('Unverified')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Waiting' }));
    expect(screen.queryByText('Imported')).toBeNull();
    rerender(<SessionSidebar state={{ ...state, status: 'disconnected' }} />);
    expect(screen.queryByRole('button', { name: 'Waiting' })).toBeNull();
    expect(sessionRow(/Imported/).hasAttribute('disabled')).toBe(true);
  });

  it('keeps the host order and switches only to the next live waiting conversation', () => {
    const switchSession = vi.fn();
    const send = vi.fn();
    renderSidebar(listing, { role: 'drive', switchSession, send });
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((entry) => within(entry).getAllByRole('button')[0].getAttribute('aria-label')))
      .toEqual(listing.sessions.map((entry) => entry.title));
    expect(within(rows[0]).getByRole('button', { description: /Needs input/ })).toBeTruthy();
    expect(within(rows[1]).getByRole('button', { description: /Working/ })).toBeTruthy();
    expect(within(rows[2]).getByRole('button', { description: /Idle/ })).toBeTruthy();
    expect(within(rows[4]).queryByText('Needs input')).toBeNull();
    expect(switchSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next waiting session, 2 waiting' }));
    expect(switchSession).toHaveBeenCalledExactlyOnceWith('below');
    expect(send).not.toHaveBeenCalled();
  });

  it('shows a count without offering a switch when only this session needs input', () => {
    const switchSession = vi.fn();
    renderSidebar(
      { ...listing, sessions: [row('mine', 'My session', waiting)] },
      { role: 'drive', switchSession },
    );
    expect(screen.getByText('1 waiting')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /next waiting/ })).toBeNull();
    expect(switchSession).not.toHaveBeenCalled();
  });

  it('wraps on the rail and drops stale attention on errors, disconnect or removal', () => {
    const switchSession = vi.fn();
    const state = {
      role: 'drive', status: 'connected', switchSession,
      sessionListing: { ...listing, currentSessionId: 'below' },
    } as unknown as IWsSessionState;
    const rail = (changes: Partial<IWsSessionState>) => (
      <SessionSidebarRail state={{ ...state, ...changes }} />
    );
    const { rerender } = render(rail({}));
    fireEvent.click(screen.getByRole('button', { name: 'Go to next waiting session, 2 waiting' }));
    expect(switchSession).toHaveBeenCalledExactlyOnceWith('above');
    for (const change of [
      { sessionsError: { code: 'list_failed', message: 'Cannot read sessions' } },
      { status: 'disconnected' },
      { role: 'observe' },
      { sessionListing: { ...listing, sessions: [listing.sessions[1]] } },
    ] as const) {
      rerender(rail(change));
      expect(screen.queryByRole('button', { name: /next waiting/ })).toBeNull();
    }
  });

  it('refreshes a visible multi-session view without queuing reads or polling old hosts', () => {
    vi.useFakeTimers();
    try {
      const requestSessions = vi.fn();
      renderSidebar(listing, { role: 'drive', requestSessions });
      vi.advanceTimersToNextTimer();
      expect(requestSessions).toHaveBeenCalledOnce();
      vi.runOnlyPendingTimers();
      expect(requestSessions).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Refresh sessions' }));
      expect(requestSessions).toHaveBeenCalledTimes(2);
      cleanup();
      renderSidebar(
        { ...listing, sessions: [row('mine', 'Old host', { live: true })] },
        { role: 'drive', requestSessions },
      );
      vi.runOnlyPendingTimers();
      expect(requestSessions).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SessionSidebar — live sessions and their clients', () => {
  it('marks live rows and counts the other clients, leaving this surface out of its own row', () => {
    renderSidebar({
      currentSessionId: 'mine',
      sessions: [
        row('mine', 'my session', { live: true, clients: 3 }),
        row('shared', 'shared session', { live: true, clients: 1 }),
        row('alone', 'only me here', { live: true, clients: 1 }),
        row('stored', 'stored only', { live: false, clients: 0 }),
      ],
      unreadableSessionIds: [],
    });
    // The current row counts 3 clients, one of them this surface.
    expect(sessionRow(/my session/).textContent).toContain('2 others');
    expect(within(sessionRow(/my session/)).getByTitle('Live in the host')).toBeTruthy();
    // Another row's clients are all others.
    expect(sessionRow(/shared session/).textContent).toContain('1 other');
    expect(sessionRow(/shared session/).textContent).not.toContain('1 others');
    expect(within(sessionRow(/stored only/)).queryByTitle('Live in the host')).toBeNull();
    expect(sessionRow(/stored only/).textContent).not.toMatch(/other/);
  });

  it('shows no count for the current row when this surface is its only client', () => {
    renderSidebar({
      currentSessionId: 'alone',
      sessions: [row('alone', 'only me here', { live: true, clients: 1 })],
      unreadableSessionIds: [],
    });
    expect(sessionRow(/only me here/).textContent).not.toMatch(/other/);
  });

  it('an older host sends neither field: rows show neither badge', () => {
    renderSidebar({
      currentSessionId: 'a',
      sessions: [row('a', 'plain'), row('b', 'plain too')],
      unreadableSessionIds: [],
    });
    expect(screen.queryByTitle('Live in the host')).toBeNull();
    expect(screen.queryByText(/other/)).toBeNull();
  });
});

describe('SessionSidebar rows have a clean accessible name and a description', () => {
  const now = new Date('2026-09-26T12:00:00.000Z');
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now }));
  afterEach(() => void vi.useRealTimers());

  it('names the row by its title alone, not the run-together visible text', () => {
    renderSidebar({
      currentSessionId: 'x',
      sessions: [row('x', 'Title validation fix', {}, now.toISOString())],
      unreadableSessionIds: [],
    });
    const button = sessionRow(/Title validation fix/);
    expect(button.getAttribute('aria-label')).toBe('Title validation fix');
    // The row's own visible text runs its title straight into the relative time with no separating
    // space (jsdom's `textContent`, like a browser's naive accessible-name computation, inserts
    // none) — exactly why the button needs an explicit `aria-label` instead of leaving its name to
    // that computation.
    expect(button.textContent).toContain('Title validation fixjust now');
  });

  it('describes the row with its relative time, reachable via aria-describedby', () => {
    renderSidebar({
      currentSessionId: 'y',
      sessions: [row('y', 'plain session', {}, now.toISOString())],
      unreadableSessionIds: [],
    });
    const button = sessionRow(/plain session/);
    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe('just now');
  });

  it('a live row with other clients gives that status, beside the relative time, through aria-describedby', () => {
    // The explicit aria-label above replaces name-from-content outright, so the live dot's and "N
    // other(s)" span's own text do not reach the accessible name — this asserts they are given as a
    // description instead, alongside the relative time.
    renderSidebar({
      currentSessionId: 'shared',
      sessions: [
        row('shared', 'shared session', { live: true, clients: 3 }, now.toISOString()),
      ],
      unreadableSessionIds: [],
    });
    const button = sessionRow(/shared session/);
    const ids = button.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids.length).toBe(2);
    const description = ids.map((id) => document.getElementById(id)?.textContent).join(' ');
    expect(description).toContain('just now');
    expect(description).toContain('Live');
    expect(description).toContain('2 others');
  });

  it('a row with no live/other status describes only the relative time (one id, not two)', () => {
    renderSidebar({
      currentSessionId: 'stored',
      sessions: [row('stored', 'stored only', { live: false, clients: 0 })],
      unreadableSessionIds: [],
    });
    const button = sessionRow(/stored only/);
    expect(button.getAttribute('aria-describedby')?.split(' ').length).toBe(1);
  });
});

/**
 * A sealed session the host cannot open has no readable record, so the host leaves it out of
 * the listing and says how many it left out; the list says so too, instead of reading as "gone".
 * Whether the host's keys are locked or it has none does not cross the wire, so the line never sends
 * anyone to unlock.
 */
describe('SessionSidebar — sealed sessions the listing leaves out', () => {
  const listingWith = (lockedSessionCount?: number): TSessionListing => ({
    currentSessionId: 'a',
    sessions: [row('a', 'plain')],
    unreadableSessionIds: [],
    ...(lockedSessionCount === undefined ? {} : { lockedSessionCount }),
  });

  it.each([
    [1, '1 saved session is sealed and not listed here.'],
    [3, '3 saved sessions are sealed and not listed here.'],
  ])('says so, once, for a count of %i, and never to unlock', (count, line) => {
    renderSidebar(listingWith(count));
    expect(screen.getAllByText(line)).toHaveLength(1);
    expect(screen.queryByText(/unlock/i)).toBeNull();
  });

  it('says nothing when the host counts none or sends no count', () => {
    renderSidebar(listingWith(0));
    expect(screen.queryByText(/sealed and/)).toBeNull();
    cleanup();
    renderSidebar(listingWith());
    expect(screen.queryByText(/sealed and/)).toBeNull();
  });
});

describe('the sidebar footer opens Settings', () => {
  afterEach(cleanup);

  it('the footer gear has an accessible name "Settings" and opens the screen', () => {
    const openSettings = vi.fn();
    renderSidebar(
      { currentSessionId: 'a', sessions: [row('a', 'plain')], unreadableSessionIds: [] },
      { openSettings },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('the collapsed rail also offers a Settings button', () => {
    const openSettings = vi.fn();
    const state = {
      setSessionSidebarOpen: () => undefined,
      newSession: () => undefined,
      openSettings,
    } as unknown as IWsSessionState;
    render(<SessionSidebarRail state={state} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(openSettings).toHaveBeenCalledOnce();
  });
});

/**
 * Session switching is one of the controls disabled while disconnected, with a
 * short tooltip explaining why (matching the status chips and the `/` command menu).
 */
describe('SessionSidebar — disabled while disconnected', () => {
  afterEach(cleanup);

  it('disables session rows and "New session", with a "Reconnecting…" tooltip', () => {
    renderSidebar(
      {
        currentSessionId: 'a',
        sessions: [row('a', 'first'), row('b', 'second')],
        unreadableSessionIds: [],
      },
      { status: 'disconnected' },
    );

    const other = sessionRow(/second/) as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    expect(other.title).toBe('Reconnecting…');
    const newSessionButton = within(screen.getByRole('complementary', { name: 'Sessions' })).getByRole(
      'button',
      { name: /New session/ },
    ) as HTMLButtonElement;
    expect(newSessionButton.disabled).toBe(true);
    expect(newSessionButton.title).toBe('Reconnecting…');
  });

  it('clicking a disabled row does not switch sessions', () => {
    const switchSession = vi.fn();
    renderSidebar(
      {
        currentSessionId: 'a',
        sessions: [row('a', 'first'), row('b', 'second')],
        unreadableSessionIds: [],
      },
      { status: 'disconnected', switchSession },
    );

    fireEvent.click(sessionRow(/second/));

    expect(switchSession).not.toHaveBeenCalled();
  });

  it('rows and New session are enabled again once connected', () => {
    renderSidebar({
      currentSessionId: 'a',
      sessions: [row('a', 'first'), row('b', 'second')],
      unreadableSessionIds: [],
    });

    const other = sessionRow(/second/) as HTMLButtonElement;
    expect(other.disabled).toBe(false);
    expect(other.title).not.toBe('Reconnecting…');
  });

  it('SessionSidebarRail also disables "New session" while disconnected', () => {
    const state = {
      status: 'disconnected',
      setSessionSidebarOpen: () => undefined,
      newSession: () => undefined,
    } as unknown as IWsSessionState;
    render(<SessionSidebarRail state={state} />);

    const newSessionButton = screen.getByRole('button', { name: 'New session' }) as HTMLButtonElement;
    expect(newSessionButton.disabled).toBe(true);
    expect(newSessionButton.title).toBe('Reconnecting…');
  });
});
