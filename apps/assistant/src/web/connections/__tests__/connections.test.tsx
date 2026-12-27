// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IConnectionView } from '../../../shared/contract';
import { CallError } from '../../app/client';
import { renderOnDesk } from '../../dev/render';
import { Connections, ConnectionsSetting } from '../Connections';

const discovered: IConnectionView = {
  id: 'c1',
  name: 'weather',
  url: 'https://weather.example/mcp',
  server: 'Weather service',
  method: 'mcp',
  authentication: 'none',
  state: 'discovered',
  tools: [
    { name: 'current_weather', description: 'Current weather in a city' },
    { name: 'set_alert', description: 'Change an alert' },
  ],
  enabledTools: [],
  checkedAt: '2026-12-19T00:41:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('personal connections', () => {
  it('loads the external catalog only when the setting is opened', async () => {
    const { calls } = renderOnDesk(<ConnectionsSetting />, {}, {
      'GET /connections': () => ({ connections: [] }),
    });
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Manage connections' }));
    expect(await screen.findByText('No external services have been added.')).toBeTruthy();
    expect(calls.map(({ route }) => route)).toEqual(['GET /connections']);
  });

  it('fills public server examples without connecting or granting tools', async () => {
    const { calls } = renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [] }),
      'POST /connections': () => ({ connection: discovered }),
    });
    await screen.findByText('No external services have been added.');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Use a service access token' }));
    const token = screen.getByLabelText<HTMLInputElement>('Access token');
    fireEvent.change(token, { target: { value: 'private-test-credential' } });
    fireEvent.change(screen.getByLabelText('MCP server URL'), { target: { value: discovered.url } });
    expect(token.value).toBe('');
    fireEvent.change(token, { target: { value: 'private-test-credential' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fill in DeepWiki' }));
    expect(screen.queryByLabelText('Access token')).toBeNull();
    expect((screen.getByLabelText('Connection name') as HTMLInputElement).value).toBe('deepwiki');
    expect((screen.getByLabelText('MCP server URL') as HTMLInputElement).value).toBe(
      'https://mcp.deepwiki.com/mcp',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill in Cloudflare Docs' }));
    expect((screen.getByLabelText('Connection name') as HTMLInputElement).value).toBe(
      'cloudflare-docs',
    );
    expect((screen.getByLabelText('MCP server URL') as HTMLInputElement).value).toBe(
      'https://docs.mcp.cloudflare.com/mcp',
    );
    expect(calls.map(({ route }) => route)).toEqual(['GET /connections']);

    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(await screen.findByText('Tools were found. No tool has returned a result yet.')).toBeTruthy();
    expect(calls.find((call) => call.route === 'POST /connections')).toEqual({
      route: 'POST /connections',
      body: { name: 'cloudflare-docs', url: 'https://docs.mcp.cloudflare.com/mcp' },
    });
    expect(screen.queryByRole('checkbox', { name: /current_weather/u })).toBeTruthy();
    expect(screen.queryByText('Available tools saved.')).toBeNull();
    expect(screen.queryByText(/@weather Tell me/u)).toBeNull();
  });

  it('shows a discovered server as unproven and grants only the selected tools', async () => {
    const { calls } = renderOnDesk(
      <Connections />,
      {},
      {
        'GET /connections': () => ({ connections: [] }),
        'POST /connections': () => ({ connection: discovered }),
        'PATCH /connections/:id': () => ({
          connection: { ...discovered, enabledTools: ['current_weather'] },
        }),
      },
    );
    expect(await screen.findByText('No external services have been added.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Connection name'), {
      target: { value: 'weather' },
    });
    fireEvent.change(screen.getByLabelText('MCP server URL'), {
      target: { value: discovered.url },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(await screen.findByText('Tools were found. No tool has returned a result yet.')).toBeTruthy();
    expect(screen.queryByText('A tool on this server returned a result.')).toBeNull();
    expect(calls.find((call) => call.route === 'POST /connections')).toEqual({
      route: 'POST /connections',
      body: { name: 'weather', url: discovered.url },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /current_weather/u }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save available tools' });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(await screen.findByText('Available tools saved.')).toBeTruthy();
    expect(calls.find((call) => call.route === 'PATCH /connections/:id')).toEqual({
      route: 'PATCH /connections/:id',
      params: ['c1'],
      body: { enabledTools: ['current_weather'] },
    });
    expect(
      screen.getByText('@weather Tell me what this service can help me find.'),
    ).toBeTruthy();
    expect(
      screen.getByText('To change a reminder or memory, send a separate message without the connection name.'),
    ).toBeTruthy();
    expect(
      screen.getByText(/Each call, including a read, waits for your approval/u),
    ).toBeTruthy();
  });

  it('keeps a service connected while the first list is on its way', async () => {
    const earlier = { ...discovered, id: 'c0', name: 'maps' };
    let answerFirst: (list: { connections: IConnectionView[] }) => void = () => undefined;
    const first = new Promise<{ connections: IConnectionView[] }>((resolve) => {
      answerFirst = resolve;
    });
    let lists = 0;
    renderOnDesk(<Connections />, {}, {
      'GET /connections': () => (++lists === 1 ? first : { connections: [earlier, discovered] }),
      'POST /connections': () => ({ connection: discovered }),
    });
    fireEvent.change(screen.getByLabelText('Connection name'), { target: { value: 'weather' } });
    fireEvent.change(screen.getByLabelText('MCP server URL'), {
      target: { value: discovered.url },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(await screen.findByRole('article', { name: 'weather' })).toBeTruthy();

    // The list asked for before the service was connected, answered last.
    await act(async () => answerFirst({ connections: [earlier] }));
    expect(screen.queryByRole('article', { name: 'weather' })).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'maps' })).toBeTruthy();
  });

  it('keeps a selection made the moment the card appears', async () => {
    renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [discovered] }),
    });
    await new Promise<void>((resolve) => {
      const appeared = new MutationObserver(() => {
        const tool = screen.queryByRole('checkbox', { name: /current_weather/u });
        if (!tool) return;
        appeared.disconnect();
        fireEvent.click(tool);
        resolve();
      });
      appeared.observe(document.body, { childList: true, subtree: true });
    });
    const save = await screen.findByRole('button', { name: 'Save available tools' });
    expect((screen.getByRole('checkbox', { name: /current_weather/u }) as HTMLInputElement).checked)
      .toBe(true);
    expect((save as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps a personal token write-only and requires an explicit tool selection', async () => {
    const token = 'private-service-access-token';
    const next = 'replacement-access-token';
    const privateConnection = { ...discovered, authentication: 'token' as const };
    const { calls } = renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [] }),
      'POST /connections': () => ({ connection: privateConnection }),
      'PUT /connections/:id/token': () => ({ connection: { ...privateConnection, id: 'c2' } }),
    });
    await screen.findByText('No external services have been added.');
    fireEvent.change(screen.getByLabelText('Connection name'), { target: { value: 'weather' } });
    fireEvent.change(screen.getByLabelText('MCP server URL'), { target: { value: discovered.url } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use a service access token' }));
    const input = screen.getByLabelText<HTMLInputElement>('Access token');
    expect(input.type).toBe('password');
    fireEvent.change(input, { target: { value: token } });
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(await screen.findByText('MCP · personal access token')).toBeTruthy();
    expect(calls.find(({ route }) => route === 'POST /connections')).toEqual({
      route: 'POST /connections', body: { name: 'weather', url: discovered.url, token },
    });
    expect(input.value).toBe('');
    expect(screen.getByRole('checkbox', { name: /current_weather/u })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save available tools' }).disabled).toBe(true);
    expect(screen.queryByText('@weather Tell me what this service can help me find.')).toBeNull();
    const replacement = screen.getByLabelText<HTMLInputElement>('Replace access token');
    fireEvent.change(replacement, { target: { value: next } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and replace token' }));
    await vi.waitFor(() => expect(calls.some(({ route }) => route === 'PUT /connections/:id/token')).toBe(true));
    expect(calls.find(({ route }) => route === 'PUT /connections/:id/token')).toEqual({
      route: 'PUT /connections/:id/token', params: ['c1'], body: { token: next },
    });
    expect(screen.queryByText(token)).toBeNull();
    expect(screen.queryByText(next)).toBeNull();
  });

  it('offers replacement or disconnect for a rejected token instead of the previous success and tools', async () => {
    const saved = { ...discovered, authentication: 'token' as const };
    renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [{
        ...saved, state: 'responded', needsSignIn: true, enabledTools: ['current_weather'],
      }] }),
      'PUT /connections/:id/token': () => ({ connection: { ...saved, id: 'c2' } }),
    });
    await screen.findByRole('article', { name: 'weather' });
    expect(screen.queryByRole('alert')?.textContent).toMatch(/rejected.*replace.*disconnect/iu);
    expect(screen.queryByText('A tool on this server returned a result.')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /current_weather/u })).toBeNull();
    expect(screen.queryByText(/@weather/u)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Disconnect' }).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Replace access token'), { target: { value: 'next-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and replace token' }));
    expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: /current_weather/u })).checked).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers a fixed direct issue read and clears credentials when switching methods', async () => {
    const token = 'example-personal-access';
    const { calls } = renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [] }),
      'POST /connections': () => ({ connection: {
        ...discovered, method: 'github-issues', name: 'issues', authentication: 'token',
        server: 'GitHub · person', url: 'https://api.github.com/issues',
        tools: [{ name: 'list_assigned_issues', description: 'Read issues', readOnly: true }],
      } }),
    });
    await screen.findByText('No external services have been added.');
    const choose = () => fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub Issues without MCP' }));
    choose();
    expect(screen.queryByLabelText('MCP server URL')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Connection name').value).toBe('issues');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Check GitHub account' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Access token'), { target: { value: token } });
    fireEvent.click(screen.getByRole('button', { name: 'Use an MCP server instead' }));
    expect(screen.queryByLabelText('Access token')).toBeNull();
    choose();
    expect(screen.getByLabelText<HTMLInputElement>('Access token').value).toBe('');
    fireEvent.change(screen.getByLabelText('Access token'), { target: { value: token } });
    fireEvent.click(screen.getByRole('button', { name: 'Check GitHub account' }));
    expect(await screen.findByText('GitHub Issues · direct API · personal access token')).toBeTruthy();
    expect(calls.find((call) => call.route === 'POST /connections')).toEqual({
      route: 'POST /connections', body: { name: 'issues', method: 'github-issues', token },
    });
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /list_assigned_issues Read only/u }).checked)
      .toBe(false);
    expect(screen.getByText('Tools were found. No tool has returned a result yet.')).toBeTruthy();
  });

  it('refuses credential-bearing URLs in the page before contacting a service', async () => {
    const { calls } = renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [] }),
    });
    await screen.findByText('No external services have been added.');
    fireEvent.change(screen.getByLabelText('Connection name'), {
      target: { value: 'example' },
    });
    fireEvent.change(screen.getByLabelText('MCP server URL'), {
      target: { value: 'https://example.com/mcp?token=secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(screen.getByRole('alert').textContent).toMatch(/HTTPS address without/u);
    expect(calls.map(({ route }) => route)).toEqual(['GET /connections']);
  });

  it('keeps a failed discovery out of the list and explains the next limitation', async () => {
    const { calls } = renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [] }),
      'POST /connections': () => {
        throw new CallError('unavailable');
      },
    });
    await screen.findByText('No external services have been added.');
    fireEvent.change(screen.getByLabelText('Connection name'), {
      target: { value: 'calendar' },
    });
    fireEvent.change(screen.getByLabelText('MCP server URL'), {
      target: { value: 'https://calendar.example/mcp' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(await screen.findByText(/The server could not be checked/u)).toBeTruthy();
    expect(screen.getByText('No external services have been added.')).toBeTruthy();
    expect(calls.filter(({ route }) => route === 'POST /connections')).toHaveLength(1);
  });

  it('names sign-in as the reason a public MCP server was not saved', async () => {
    renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [] }),
      'POST /connections': () => {
        throw new CallError('sign_in_required');
      },
    });
    await screen.findByText('No external services have been added.');
    fireEvent.change(screen.getByLabelText('Connection name'), {
      target: { value: 'private' },
    });
    fireEvent.change(screen.getByLabelText('MCP server URL'), {
      target: { value: 'https://private.example/mcp' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    expect(await screen.findByText(/This server requires sign-in/u)).toBeTruthy();
    expect(screen.getByText('No external services have been added.')).toBeTruthy();
  });

  it('disconnects a saved server so it is no longer offered', async () => {
    const { calls } = renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({ connections: [discovered] }),
      'DELETE /connections/:id': () => ({ removed: true }),
    });
    await screen.findByText('Tools were found. No tool has returned a result yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Disconnected. This server will no longer be offered to Desk.')).toBeTruthy();
    expect(screen.getByText('No external services have been added.')).toBeTruthy();
    expect(calls.find(({ route }) => route === 'DELETE /connections/:id')).toEqual({
      route: 'DELETE /connections/:id',
      params: ['c1'],
    });
  });

  it('describes a completed tool result without claiming it was a read', async () => {
    renderOnDesk(<Connections />, {}, {
      'GET /connections': () => ({
        connections: [{ ...discovered, state: 'responded', enabledTools: ['set_alert'] }],
      }),
    });
    expect(await screen.findByText('A tool on this server returned a result.')).toBeTruthy();
    expect(screen.queryByText('Tools were found. No tool has returned a result yet.')).toBeNull();
  });
});
