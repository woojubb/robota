// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPersonalApi } from '../../shell/client.js';
import { SettingsView } from '../Settings.js';
import { DEFAULT_PREFERENCES } from '../../testing/offers-world.js';

import type { ISettings } from '../../../src/settings/contract.js';

afterEach(cleanup);

const sharedSettings = {
  stateDir: '/home/person/.personal',
  browser: { available: false },
};

function mountSettings(settings: ISettings) {
  const save = vi.fn<(profile: unknown) => void>();
  const api = createPersonalApi(async (url, init) => {
    if (url === 'api/settings') return Response.json(settings);
    if (url === 'api/settings/provider' && init?.method === 'PUT') {
      save(JSON.parse(String(init.body)));
      return Response.json({ saved: true, restartRequired: true });
    }
    if (url === 'api/delivery') {
      return Response.json({
        settings: {
          dailyLimit: 3,
          quietHours: { enabled: true, from: '22:00', to: '08:00' },
          digest: { enabled: true, at: '08:00' },
        },
        today: { sent: 0, limit: 3 },
        waitingInDigest: 0,
      });
    }
    if (url === 'api/tasks/offer-preferences')
      return Response.json({ preferences: DEFAULT_PREFERENCES });
    if (url === 'api/delivery/webhook')
      return Response.json({ configured: false, format: 'plain' });
    return Response.json({ error: 'Route not found' }, { status: 404 });
  });
  render(<SettingsView api={api} />);
  return save;
}

describe('Personal Agent model settings', () => {
  it('shows the actual hosted model without editable fields or a restart instruction', async () => {
    const save = mountSettings({
      ...sharedSettings,
      providerManaged: true,
      providerTypes: ['openai'],
      activeProvider: { type: 'openai', model: 'hosted-model' },
    });
    const region = within(await screen.findByRole('region', { name: 'Model' }));
    expect(region.getByText('In use: openai / hosted-model')).toBeTruthy();
    expect(region.getByText('Your host manages the provider and model.')).toBeTruthy();
    expect(region.queryByRole('form')).toBeNull();
    expect(region.queryByText(/restart/iu)).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('says when no context window is known for the model in use', async () => {
    mountSettings({
      ...sharedSettings,
      providerTypes: ['openai'],
      activeProvider: { type: 'openai', model: 'gateway-model' },
      contextWindowNote:
        'No context window is known for gateway-model: state it in options.models.',
    });
    const region = within(await screen.findByRole('region', { name: 'Model' }));
    expect(region.getByText(/No context window is known for gateway-model/u)).toBeTruthy();
  });

  it('shows pending standalone settings and clears provider-specific fields when the provider changes', async () => {
    const save = mountSettings({
      ...sharedSettings,
      providerTypes: ['openai', 'anthropic'],
      providerRestartRequired: true,
      provider: {
        type: 'openai',
        model: 'saved-model',
        baseURL: 'https://gateway.example.test/v1',
        apiKeyEnv: 'SCRIPTED_KEY',
      },
      activeProvider: { type: 'openai', model: 'active-model' },
    });
    const region = within(await screen.findByRole('region', { name: 'Model' }));
    expect(region.getByText('In use: openai / active-model')).toBeTruthy();
    expect(region.getByDisplayValue('saved-model')).toBeTruthy();
    expect(region.getByRole('status').textContent).toMatch(/restart/iu);
    fireEvent.change(region.getByLabelText('Provider'), { target: { value: 'anthropic' } });
    expect(
      region.getByRole<HTMLInputElement>('textbox', { name: 'Base URL (optional)' }).value,
    ).toBe('');
    expect(
      region.getByRole<HTMLInputElement>('textbox', { name: /environment variable/iu }).value,
    ).toBe('');
    fireEvent.change(region.getByLabelText('Model', { selector: 'input' }), {
      target: { value: 'selected-model' },
    });
    fireEvent.click(region.getByRole('button', { name: 'Save model' }));
    expect(save).toHaveBeenCalledWith({ type: 'anthropic', model: 'selected-model' });
    await waitFor(() => {
      expect(region.getByRole<HTMLButtonElement>('button', { name: 'Save model' }).disabled).toBe(
        false,
      );
    });
    expect(region.getByText('In use: openai / active-model')).toBeTruthy();
  });
});
