// @vitest-environment jsdom
/**
 * In a folder not trusted yet the desktop app starts nothing and asks the person first: trust
 * the folder, start Restricted, or quit. A grant the CLI refuses keeps the question up with its reason.
 */

import { testProduct } from './product-fixture.js';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App.js';

import type { IClientTrustQuestion } from '@robota-sdk/agent-ui-web/client';
import type { IGuiHost } from '../gui-host.js';

afterEach(cleanup);

const QUESTION: IClientTrustQuestion = {
  folder: '/work/repo',
  loads: [
    '  [file] AGENTS.md — Agent instructions',
    '  [directory] .fixture-state/skills — Project skills',
  ],
};

function desktopHost(overrides: Partial<IGuiHost> = {}): IGuiHost {
  return {
    kind: 'desktop',
    getEndpoint: vi.fn(() => new Promise<string | null>(() => {})),
    signalReady: () => {},
    onState: () => () => {},
    onOpenSettings: () => () => {},
    restartRuntime: async () => {},
    trustQuestion: vi.fn(async () => QUESTION),
    answerTrust: vi.fn(async () => ({})),
    ...overrides,
  };
}

/** Render, then let React take in everything that follows the host's answer to the trust question. */
async function renderAnswered(host: IGuiHost): Promise<void> {
  render(<App product={testProduct} host={host} />);
  await act(async () => {
    await vi.mocked(host.trustQuestion!).mock.results[0]!.value;
  });
}

describe('the trust question', () => {
  it('names the folder and what trust would load, before asking for the endpoint', async () => {
    const host = desktopHost();
    await renderAnswered(host);
    const dialog = screen.getByRole('dialog', { name: 'Do you trust this folder?' });
    expect(dialog.textContent).toContain('/work/repo');
    expect(screen.getByLabelText('What trust would load').textContent).toContain('AGENTS.md');
    expect(host.getEndpoint).not.toHaveBeenCalled();
  });

  it.each([
    ['Trust folder', 'trust'],
    ['Start Restricted', 'restricted'],
    ['Quit', 'quit'],
  ] as const)('%s answers %s and waits for the host', async (label, choice) => {
    const host = desktopHost({
      answerTrust: vi.fn(() => new Promise<{ error?: string }>(() => {})),
    });
    await renderAnswered(host);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(host.answerTrust).toHaveBeenCalledWith(choice);
    // One answer at a time: the host reloads the page once it has one.
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(button);
    }
    expect(host.answerTrust).toHaveBeenCalledTimes(1);
  });

  it('keeps the question up with the reason when the grant is refused', async () => {
    const host = desktopHost({
      answerTrust: vi.fn(async () => ({ error: 'Workspace trust store is unavailable.' })),
    });
    await renderAnswered(host);
    const trust = screen.getByRole('button', { name: 'Trust folder' });
    await act(async () => {
      fireEvent.click(trust);
    });
    expect(screen.getByRole('alert').textContent).toBe('Workspace trust store is unavailable.');
    expect(screen.getByRole('button', { name: 'Start Restricted' }).getAttribute('aria-disabled')).not.toBe('true');
  });

  it('asks nothing and connects when the host has no question', async () => {
    const host = desktopHost({ trustQuestion: vi.fn(async () => null) });
    await renderAnswered(host);
    expect(host.getEndpoint).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Starting the agent…')).toBeTruthy();
  });

  it('the load list is a collapsed Details, closed to a plain sentence', async () => {
    const host = desktopHost();
    await renderAnswered(host);
    const dialog = screen.getByRole('dialog', { name: 'Do you trust this folder?' });
    expect(dialog.textContent).toContain(
      "Trusting this folder lets Test Product use the project's own settings, hooks, skills and MCP servers.",
    );
    expect(screen.getByText('Details').closest('details')).toBeTruthy();
  });

  it('no per-path noise — nothing known (e.g. non-Linux) shows no Details at all', async () => {
    const host = desktopHost({ trustQuestion: vi.fn(async () => ({ folder: '/work/repo', loads: [] })) });
    await renderAnswered(host);
    expect(screen.getByRole('dialog', { name: 'Do you trust this folder?' })).toBeTruthy();
    expect(screen.queryByText('Details')).toBeNull();
    expect(screen.queryByLabelText('What trust would load')).toBeNull();
  });
});
