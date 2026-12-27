import { describe, expect, it, vi } from 'vitest';

import { requestComputerUse } from '../computer-use.js';
import type { MessageBoxOptions } from 'electron';

function dialogs(...answers: number[]) {
  return {
    ask: vi.fn(async (_question: MessageBoxOptions) => answers.shift() ?? 0),
    choose: vi.fn(async (): Promise<string | undefined> => '/picked'),
    guide: vi.fn(async () => undefined),
    prepare: vi.fn((_file: string) => ({
      path: '/installed/agent-desktop',
      arguments: (access: 'observe' | 'control') => ['private-runtime', access],
    })),
  };
}

describe('native Computer Use setup', () => {
  it('requires a trusted local session before offering a file or access', async () => {
    const host = dialogs(1, 1);
    expect(await requestComputerUse(host, false)).toBeUndefined();
    expect(host.choose).not.toHaveBeenCalled();
    expect(host.prepare).not.toHaveBeenCalled();
  });

  it('offers the installation guide without looking for or launching a command', async () => {
    const host = dialogs(2);
    expect(await requestComputerUse(host, true)).toBeUndefined();
    expect(host.guide).toHaveBeenCalledOnce();
    expect(host.choose).not.toHaveBeenCalled();
  });

  it('explains how to recover when the executable is missing', async () => {
    const host = dialogs(1, 1);
    host.prepare.mockImplementation(() => { throw new Error('untrusted path'); });
    expect(await requestComputerUse(host, true)).toBeUndefined();
    expect(host.guide).toHaveBeenCalledOnce();
    expect(JSON.stringify(host.ask.mock.calls)).not.toContain('untrusted path');
  });

  it('shows the resolved file and sensitive data warning before observation', async () => {
    const host = dialogs(1, 1);
    expect(await requestComputerUse(host, true)).toEqual({
      args: ['private-runtime', 'observe'], label: 'Observe only',
    });
    const question = host.ask.mock.calls[1]?.[0];
    expect(question?.detail).toContain('/installed/agent-desktop');
    expect(question?.detail).toContain('clipboard');
    expect(question?.detail).toContain('draft');
    expect(question?.cancelId).toBe(0);
    expect(question?.defaultId).toBe(0);
  });

  it('requires separate confirmation for actions and fails closed on dismissal', async () => {
    expect(await requestComputerUse(dialogs(1, 0), true)).toBeUndefined();
    expect(await requestComputerUse(dialogs(1, 2, 0), true)).toBeUndefined();
    expect(await requestComputerUse(dialogs(1, 2, 1), true)).toEqual({
      args: ['private-runtime', 'control'], label: 'Actions allowed',
    });
  });
});
