// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import type { IMcpApprovalView } from '../../../shared/contract';
import { renderOnDesk } from '../../dev/render';
import { McpCard } from '../McpCard';

afterEach(cleanup);

const approval: IMcpApprovalView = {
  id: 'approval-1',
  service: 'Calendar',
  server: 'calendar',
  url: 'https://calendar.example/mcp',
  tool: 'create_event',
  arguments: { title: 'Private meeting', when: 'Friday 09:00' },
  state: 'waiting',
  createdAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-19T01:00:00.000Z',
};

it('shows the destination and exact arguments before a one-call approval', async () => {
  const { calls } = renderOnDesk(<McpCard approval={approval} />, {}, {
    'POST /mcp-approvals/:id': () => ({ approval: { ...approval, state: 'approved' } }),
  });
  const text = document.body.textContent;
  expect(text).toContain('https://calendar.example/mcp');
  expect(text).toContain('create_event');
  expect(text).toContain('Private meeting');
  expect(text).toContain('Friday 09:00');
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  expect(await screen.findByText('Allowed this request. The service may still be working.'))
    .toBeTruthy();
  expect(calls).toEqual([{
    route: 'POST /mcp-approvals/:id', params: ['approval-1'], body: { approve: true },
  }]);
});

it('names a paired computer as the method without presenting a fictitious URL', async () => {
  const local = {
    ...approval,
    service: 'My notes',
    url: 'On your paired computer',
    method: 'companion' as const,
    tool: 'search_notes',
    arguments: { query: 'meeting' },
  };
  const { calls } = renderOnDesk(<McpCard approval={local} />, {}, {
    'POST /mcp-approvals/:id': () => ({ approval: { ...local, state: 'declined' as const } }),
  });
  expect(screen.getByText('Method')).toBeTruthy();
  expect(screen.getByText('Paired computer · local MCP')).toBeTruthy();
  expect(screen.queryByText('On your paired computer')).toBeNull();
  expect(screen.getByText('search_notes')).toBeTruthy();
  expect(screen.getByText(/"query": "meeting"/u)).toBeTruthy();
  expect(screen.getByText(/Local reads need robota desk serve/u)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Do not allow' }));
  expect(await screen.findByText('This request was not sent.')).toBeTruthy();
  expect(calls).toEqual([{
    route: 'POST /mcp-approvals/:id', params: ['approval-1'], body: { approve: false },
  }]);
});
