// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { resolveDesktopHost } from '../gui-host.js';
import { App } from '../App.js';
import { testProduct } from './product-fixture.js';

afterEach(cleanup);

it('renders session history on the real conversation surface from an admitted desktop port', async () => {
  let receive = (_frame: string): void => {};
  const sent: string[] = [];
  const bridge = {
    subscribe: (frame: (value: string) => void, _close: () => void, ready: () => void) => {
      receive = frame;
      ready();
      return () => { bridge.close(); };
    },
    send: (frame: string) => { sent.push(frame); return true; },
    close: vi.fn(),
  };
  const preload = {
    runtimeMode: 'secure' as const,
    signalReady: vi.fn(),
    getEndpoint: vi.fn(async () => 'ws://localhost:9000'),
    onState: () => () => {},
    onOpenSettings: () => () => {},
    pickFiles: async () => [],
    getPathForFile: () => '',
  };
  const host = resolveDesktopHost({ document, location, bridge: preload, desktopSession: bridge });
  const view = render(<App host={host} product={testProduct} />);
  await waitFor(() => expect(preload.signalReady).toHaveBeenCalled());
  expect(sent).toContain('{"type":"get-messages"}');
  act(() => receive(JSON.stringify({ type: 'messages', messages: [], display: [
    { type: 'text', role: 'assistant', content: 'Secure session history' },
  ] })));
  expect(await screen.findByText('Secure session history')).toBeTruthy();
  expect(screen.getByText('app')).toBeTruthy();
  expect(preload.getEndpoint).not.toHaveBeenCalled();
  view.unmount();
  expect(bridge.close).toHaveBeenCalledOnce();
});
