// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderOnDesk } from '../../dev/render';
import { CallError } from '../../app/client';
import { CompanionsSetting } from '../Companions';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows the pair code only on request and never calls a paired computer a connected service', async () => {
  let paired = false;
  const { calls } = renderOnDesk(<CompanionsSetting />, {}, {
    'GET /companions': () => ({ companions: paired ? [{
      id: 'device-1', name: 'My Mac', pairedAt: '2026-12-21T00:00:00Z',
    }] : [] }),
    'POST /companion-pair-code': () => ({
      code: `person_1.${'a'.repeat(43)}`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }),
    'DELETE /companions/:id': () => ({ removed: true }),
  });
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Manage local companions' }));
  expect(await screen.findByText('No local computers are paired.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Get pairing code' }));
  expect(await screen.findByLabelText('One-use pairing code')).toBeTruthy();
  expect(screen.getByText(/robota desk pair/u)).toBeTruthy();
  expect(screen.getByText(/Pairing alone does not connect a service/u)).toBeTruthy();
  paired = true;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh paired computers' }));
  expect(await screen.findByText('My Mac')).toBeTruthy();
  expect(screen.getByText('Paired. No external service is connected yet.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Revoke pairing' }));
  expect(await screen.findByText(/The local pairing was revoked/u)).toBeTruthy();
  expect(calls.map(({ route }) => route)).toEqual([
    'GET /companions', 'POST /companion-pair-code', 'GET /companions', 'DELETE /companions/:id',
  ]);
});

it('does not call a failed catalog load an empty list', async () => {
  renderOnDesk(<CompanionsSetting />, {}, {
    'GET /companions': () => { throw new CallError('unavailable'); },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Manage local companions' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('No local computers are paired.')).toBeNull();
});

it('hides the previous code before reissue when the replacement response is lost', async () => {
  let issued = 0;
  const { calls } = renderOnDesk(<CompanionsSetting />, {}, {
    'GET /companions': () => ({ companions: [] }),
    'POST /companion-pair-code': () => {
      issued += 1;
      if (issued === 2) throw new CallError('unavailable');
      return { code: `person_1.${'a'.repeat(43)}`, expiresAt: new Date(Date.now() + 300_000).toISOString() };
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Manage local companions' }));
  await screen.findByText('No local computers are paired.');
  fireEvent.click(screen.getByRole('button', { name: 'Get pairing code' }));
  expect(await screen.findByLabelText('One-use pairing code')).toBeTruthy();
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Get pairing code' });
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByLabelText('One-use pairing code')).toBeNull();
  expect(calls.filter(({ route }) => route === 'POST /companion-pair-code')).toHaveLength(2);
});
