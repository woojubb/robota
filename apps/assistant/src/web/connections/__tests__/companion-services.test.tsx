// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ICompanionServiceView } from '../../../shared/contract';
import { CallError } from '../../app/client';
import { renderOnDesk } from '../../dev/render';
import { CompanionServices, CompanionServicesSetting } from '../CompanionServices';

const service: ICompanionServiceView = {
  id: 'local-1',
  alias: 'notes',
  displayName: 'My local notes',
  companionId: 'device-1',
  companionName: 'My Mac',
  manifestDigest: 'a'.repeat(64),
  state: 'discovered',
  tools: [
    { name: 'search_notes', description: 'Find notes', inputSchema: { type: 'object' }, readOnly: true },
    { name: 'list_tags', description: 'List tags', inputSchema: { type: 'object' }, readOnly: true },
  ],
  enabledTools: [],
  checkedAt: '2026-12-21T00:00:00Z',
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('loads local service metadata only when opened and names the next action when empty', async () => {
  const { calls } = renderOnDesk(<CompanionServicesSetting />, {}, {
    'GET /companion-services': () => ({ services: [] }),
  });
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Manage local services' }));
  expect(await screen.findByText(/Pair a computer, then run robota desk serve/u)).toBeTruthy();
  expect(calls.map(({ route }) => route)).toEqual(['GET /companion-services']);
  expect(screen.queryByText(/returned a result/u)).toBeNull();
});

it('shows a registered service as unproven and grants only selected read tools', async () => {
  const { calls } = renderOnDesk(<CompanionServices />, {}, {
    'GET /companion-services': () => ({ services: [service] }),
    'PATCH /companion-services/:id': () => ({
      service: { ...service, enabledTools: ['search_notes'] },
    }),
  });
  expect(await screen.findByText('Tools were registered. No tool has returned a result yet.'))
    .toBeTruthy();
  expect(screen.queryByText('A read tool returned a result earlier.')).toBeNull();
  expect(screen.getByText('Computer: My Mac')).toBeTruthy();
  expect(screen.getByText(`Local manifest fingerprint: ${service.manifestDigest}`)).toBeTruthy();
  expect(screen.getByText('Paired computer · local MCP')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /search_notes/u }));
  fireEvent.click(screen.getByRole('button', { name: 'Save available read tools' }));
  expect(await screen.findByText('Available read tools saved.')).toBeTruthy();
  expect(calls.find(({ route }) => route === 'PATCH /companion-services/:id')).toEqual({
    route: 'PATCH /companion-services/:id',
    params: ['local-1'],
    body: { enabledTools: ['search_notes'] },
  });
  expect(screen.getByText('@notes Tell me what this service can help me find.')).toBeTruthy();
  expect(screen.getByText(/Each read waits for your approval/u)).toBeTruthy();
  expect(screen.getByText(/run robota desk serve on My Mac and keep it open/u)).toBeTruthy();
  expect(screen.getByText(/Desk cannot confirm that it is running/u)).toBeTruthy();
});

it('keeps a selection made the moment the card appears', async () => {
  renderOnDesk(<CompanionServices />, {}, {
    'GET /companion-services': () => ({ services: [service] }),
  });
  await new Promise<void>((resolve) => {
    const appeared = new MutationObserver(() => {
      const tool = screen.queryByRole('checkbox', { name: /search_notes/u });
      if (!tool) return;
      appeared.disconnect();
      fireEvent.click(tool);
      resolve();
    });
    appeared.observe(document.body, { childList: true, subtree: true });
  });
  const save = await screen.findByRole('button', { name: 'Save available read tools' });
  expect((screen.getByRole('checkbox', { name: /search_notes/u }) as HTMLInputElement).checked)
    .toBe(true);
  expect((save as HTMLButtonElement).disabled).toBe(false);
});

it('labels a successful read and last contact as historical, without claiming the computer is online', async () => {
  renderOnDesk(<CompanionServices />, {}, {
    'GET /companion-services': () => ({ services: [{
      ...service,
      state: 'responded',
      enabledTools: ['search_notes'],
      companionLastSeenAt: '2026-12-21T00:00:00Z',
      lastUsedAt: '2026-12-21T00:00:00Z',
    }] }),
  });
  expect(await screen.findByText('A read tool returned a result earlier.')).toBeTruthy();
  expect(screen.getByText(/Last authenticated contact:.*past activity, not an online status/u))
    .toBeTruthy();
  expect(screen.getByText(/run robota desk serve on My Mac and keep it open/u)).toBeTruthy();
});

it('removes only the Desk service record and explains that the local manifest remains', async () => {
  const { calls } = renderOnDesk(<CompanionServices />, {}, {
    'GET /companion-services': () => ({ services: [service] }),
    'DELETE /companion-services/:id': () => ({ removed: true }),
  });
  await screen.findByText('My local notes');
  fireEvent.click(screen.getByRole('button', { name: 'Remove from Desk' }));
  expect(await screen.findByText(/manifest remains on your computer/u)).toBeTruthy();
  expect(screen.getByText(/No local service has been registered/u)).toBeTruthy();
  expect(calls.find(({ route }) => route === 'DELETE /companion-services/:id')).toEqual({
    route: 'DELETE /companion-services/:id', params: ['local-1'],
  });
});

it('does not show a failed local catalog load as an empty list', async () => {
  renderOnDesk(<CompanionServices />, {}, {
    'GET /companion-services': () => { throw new CallError('unavailable'); },
  });
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText(/No local service has been registered/u)).toBeNull();
});
