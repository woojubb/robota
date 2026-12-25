// @vitest-environment jsdom
/**
 * The empty conversation says that the session is connected, and that a message can be sent, only while
 * that is so. What it says of the agent is true either way.
 */

import { render } from '../../testing/product-provider.js';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { SessionSurface } from '../SessionSurface.js';

import type { IWsSessionState } from '../../hooks/useSessionClient.js';

afterEach(cleanup);

const surface = (connection: Pick<IWsSessionState, 'status' | 'sessionReady'>) => (
  <SessionSurface
    state={
      {
        connectionLost: false,
        messages: [],
        activeTools: [],
        streamingText: '',
        isThinking: false,
        executionWorkspace: null,
        commandCatalog: null,
        sessionStatus: null,
        sessionListing: null,
        pendingPrompts: [],
        queuedPrompt: null,
        sessionNotices: [],
        scheduledTasks: [],
        send: () => {},
        ...connection,
      } as unknown as IWsSessionState
    }
  />
);

const said = (): string | null | undefined =>
  screen.getByRole('heading', { name: 'What are we working on?' }).nextElementSibling?.textContent;

it('says the session is connected only once it is', () => {
  const { rerender } = render(surface({ status: 'connecting', sessionReady: false }));
  const unconnected =
    'The agent works in the host runtime and asks you here before anything that needs your permission.';
  expect(said()).toBe(unconnected);
  // The socket is up, and the session behind it is not there yet.
  rerender(surface({ status: 'connected', sessionReady: false }));
  expect(said()).toBe(unconnected);
  rerender(surface({ status: 'connected', sessionReady: true }));
  expect(said()).toBe(
    'Session connected. Send a message to start — the agent works in the host runtime and asks you here before anything that needs your permission.',
  );
});
