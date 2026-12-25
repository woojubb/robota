// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { App } from '../../App.js';

import type { IPersonalApi } from '../client.js';

vi.mock('@robota-sdk/agent-ui-web/client', () => ({
  ProductIdentityProvider: ({ children }: { children: React.ReactNode }) => children,
  SessionSurface: () => null,
  useWsSession: () => ({ status: 'connecting', messages: [], setSessionSidebarOpen() {} }),
}));

// A space whose change reloads the tabs, as its settings do.
vi.mock('../../spaces/Spaces.js', () => ({
  CreateSpaceView: () => null,
  SpaceView: ({ onChanged }: { onChanged: () => void }) => (
    <button onClick={onChanged}>Rename the space</button>
  ),
}));

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

/** The page with its tabs loaded, and the saves it sends, which stay under way until the test ends them. */
async function openPage() {
  const saves: {
    readonly tabs: readonly string[];
    readonly signal: AbortSignal;
    succeed(): void;
    fail(): void;
  }[] = [];
  let arrived = (): void => undefined;
  const space = { id: 'space-garden', name: 'Garden' };
  const api = {
    spaces: async () => [{ ...space }],
    tabs: async () => [],
    saveTabs: (tabs: readonly string[], signal: AbortSignal) =>
      new Promise((resolve, reject) => {
        saves.push({
          tabs,
          signal,
          succeed: () => resolve({ tabs }),
          fail: () => reject(new Error('The agent did not answer')),
        });
        arrived();
      }),
    sideChats: async () => [],
    notifications: async () => ({ messages: [], latest: 0 }),
  } as unknown as IPersonalApi;
  render(<App wsUrl="ws://127.0.0.1/chat" api={api} />);
  await screen.findByRole('list', { name: 'Tabs', busy: false });
  return {
    space,
    saves,
    nextSave: () => new Promise<void>((resolve) => (arrived = resolve)),
    moveChatDown: () =>
      fireEvent.keyDown(screen.getByRole('button', { name: 'Chat' }), {
        key: 'ArrowDown',
        altKey: true,
      }),
  };
}

it.each(['succeed', 'fail'] as const)(
  'sends one more save, with the last order, for the moves made during a save that comes to %s',
  async (outcome) => {
    const { saves, nextSave, moveChatDown } = await openPage();
    moveChatDown();
    moveChatDown();
    moveChatDown();
    expect(saves).toHaveLength(1);

    const second = nextSave();
    saves[0]![outcome]();
    await second;
    const third = nextSave();
    saves[1]!.succeed();
    moveChatDown();
    await third;
    // Where each save puts the chat: the second move, made and passed during the first save, is in none.
    expect(saves.map(({ tabs }) => tabs.indexOf('chat'))).toEqual([1, 3, 4]);
  },
);

it('gives up a save that gets no answer in time, and sends the last order', async () => {
  const { saves, moveChatDown } = await openPage();
  vi.useFakeTimers();
  moveChatDown();
  moveChatDown();
  moveChatDown();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(saves).toHaveLength(1);
  expect(saves[0]!.signal.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  expect(saves[0]!.signal.aborted).toBe(true);
  expect(saves.map(({ tabs }) => tabs.indexOf('chat'))).toEqual([1, 3]);
});

it('keeps the order the person made when the tabs are loaded again before it is stored', async () => {
  const { space, saves, moveChatDown } = await openPage();
  const tabNames = (): (string | null)[] =>
    within(screen.getByRole('list', { name: 'Tabs' }))
      .getAllByRole('button')
      .map((button) => button.textContent);
  fireEvent.click(screen.getByRole('button', { name: 'Garden' }));
  moveChatDown();
  const moved = tabNames();
  expect(moved.indexOf('Chat')).toBe(1);

  // The agent still answers the order it had, together with the space's new name.
  space.name = 'Orchard';
  fireEvent.click(screen.getByRole('button', { name: 'Rename the space' }));
  await screen.findByRole('button', { name: 'Orchard' });
  expect(tabNames()).toEqual(moved.map((name) => (name === 'Garden' ? 'Orchard' : name)));
  saves[0]!.succeed();
});
