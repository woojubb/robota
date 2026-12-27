import { createIdentityContext, toPairingUrl } from '@robota-sdk/agent-remote-pairing';
import { act, render, screen } from '@testing-library/react';
import React from 'react';

import type {
  createRtcSessionClient,
  IRtcSessionClientCallbacks,
} from '../../client/rtc-session-client';

let callbacks: IRtcSessionClientCallbacks;
jest.mock('../../client/rtc-session-client', () => ({
  createRtcSessionClient: ((_options, given) => {
    callbacks = given;
    return { connect: () => {}, disconnect: () => {}, send: () => {}, status: () => 'connected' };
  }) satisfies typeof createRtcSessionClient,
}));

// agent-ui-web's CommonJS build requires these ESM-only packages, which Jest cannot load. No case here renders
// markdown, so a stub is enough.
jest.mock('react-markdown', () => ({ __esModule: true, default: () => null }), { virtual: true });
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }), { virtual: true });

import { RemoteClient } from '../RemoteClient';

afterEach(() => jest.restoreAllMocks());

it('says that the browser could not save the pairing while the session goes on, until a save succeeds', () => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  const error = new Error('storage is full');
  render(
    <RemoteClient
      product={{
        identity: { displayName: 'Test Product', cliName: 'test-product' },
        storage: { browserNamespace: 'test-product' },
      }}
      cryptoContext={createIdentityContext('test-product')}
      credentialDatabase="test-product-credentials"
      href={toPairingUrl('https://remote.example/?relay=wss%3A%2F%2Frelay.test', {
        rendezvous: 'rv-abc',
        secret: 'sec-xyz',
      })}
    />,
  );
  act(() => callbacks.onStatusChange('awaiting-approval'));
  expect(screen.getByRole('heading').textContent).toBe('Check your computer');
  expect(screen.getByText(/only if you opened this link/)).toBeTruthy();
  act(() => callbacks.onStatusChange('connected'));
  expect(screen.getByRole('heading').textContent).toBe('Ready to follow along');
  expect(screen.queryByRole('alert')).toBeNull();

  act(() => callbacks.onCredentialSettled?.({ saved: false, error }));
  expect(screen.getByRole('alert').textContent).toContain('could not save the pairing');
  expect(screen.getByRole('status').textContent).toBe('Connected');
  expect(logged).toHaveBeenCalledWith('The pairing could not be saved.', error);

  act(() => callbacks.onCredentialSettled?.({ saved: true }));
  expect(screen.queryByRole('alert')).toBeNull();
});
