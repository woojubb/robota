// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, it } from 'vitest';

import type { IConnectionView } from '../../../shared/contract';
import { CallError } from '../../app/client';
import { renderOnDesk } from '../../dev/render';
import { Connections, ConnectionsSetting } from '../Connections';

const issuer = 'https://calendar.example.com';
const service: IConnectionView = {
  id: 'c1', name: 'calendar', url: issuer + '/mcp', server: 'Calendar', method: 'mcp',
  authentication: 'oauth', issuer, scope: 'events.read', state: 'discovered',
  checkedAt: '2026-12-19T00:41:00.000Z', enabledTools: [], tools: [{ name: 'list', description: 'Read' }],
};

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/app');
});

it('shows the issuer and scope before browser consent and withdraws the link on address change', async () => {
  const { calls } = renderOnDesk(<Connections />, {}, {
    'GET /connections': () => ({ connections: [] }),
    'POST /connections/oauth/start': () => ({ url: issuer + '/authorize', issuer, scope: 'events.read' }),
  });
  await screen.findByText('No external services have been added.');
  fireEvent.change(screen.getByLabelText('Connection name'), { target: { value: 'calendar' } });
  fireEvent.change(screen.getByLabelText('MCP server URL'), { target: { value: service.url } });
  fireEvent.click(screen.getByRole('button', { name: 'Check browser sign-in' }));
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(issuer + '/authorize');
  expect(screen.getByText('Sign-in provider: ' + issuer)).toBeTruthy();
  expect(screen.getByText('Requested permissions: events.read')).toBeTruthy();
  expect(calls.map((call) => call.route)).toEqual(['GET /connections', 'POST /connections/oauth/start']);
  fireEvent.change(screen.getByLabelText('MCP server URL'), { target: { value: service.url + '/other' } });
  expect(screen.queryByRole('link')).toBeNull();
});

it('strips callback fields, completes once and shows the returned scope with no grants', async () => {
  history.replaceState(null, '', '/app/settings?state=once&code=fixture&iss=' + encodeURIComponent(issuer));
  let done = false;
  const { made } = renderOnDesk(<StrictMode><ConnectionsSetting /></StrictMode>, {}, {
    'GET /connections': () => ({ connections: done ? [service] : [] }),
    'POST /connections/oauth/finish': () => {
      done = true;
      return { connection: service };
    },
  });
  expect(await screen.findByText('Granted permissions: events.read')).toBeTruthy();
  expect(made('POST /connections/oauth/finish')).toEqual([{
    route: 'POST /connections/oauth/finish', body: { state: 'once', code: 'fixture', issuer },
  }]);
  expect(location.search).toBe('');
  expect(screen.queryByLabelText('Replace access token')).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /list May change data/u }).checked).toBe(false);
});

it('discards a code accompanied by an error and keeps an interrupted login out of the list', async () => {
  history.replaceState(null, '', '/app/settings?state=once&code=unused&error=denied&iss=elsewhere');
  const { made } = renderOnDesk(<ConnectionsSetting />, {}, {
    'GET /connections': () => ({ connections: [] }),
    'POST /connections/oauth/finish': () => { throw new CallError('invalid'); },
  });
  expect(await screen.findByText(/Sign-in did not finish/u)).toBeTruthy();
  expect(made('POST /connections/oauth/finish')[0]?.body).toEqual({ state: 'once' });
  expect(location.search).toBe('');
  expect(screen.queryByText(/unused|denied|elsewhere/u)).toBeNull();
});

it.each(['confirmed', 'unconfirmed', 'unsupported'] as const)('shows expired access and %s revocation', async (remoteRevocation) => {
  renderOnDesk(<Connections />, {}, {
    'GET /connections': () => ({ connections: [{ ...service, needsSignIn: true, enabledTools: ['list'] }] }),
    'DELETE /connections/:id': () => ({ removed: true, remoteRevocation }),
  });
  expect(await screen.findByText(/Sign-in expired/u)).toBeTruthy();
  expect(screen.queryByText(/@calendar/u)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
  const copy = remoteRevocation === 'confirmed' ? /service confirmed the revocation/u
    : remoteRevocation === 'unconfirmed' ? /could not confirm remote revocation/u : /no supported revocation/u;
  expect(await screen.findByText(copy)).toBeTruthy();
});
