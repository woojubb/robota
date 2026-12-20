import { afterEach, describe, expect, it, vi } from 'vitest';

import { readDeliveryUsage, waitForDeliveryLimit } from './delivery-project.mjs';

const PROJECT = 'p_abcdefghijklmnop';
const BEFORE = {
  projectId: PROJECT,
  day: '2026-12-20',
  dailyUnitLimit: 20_000,
  units: 19_916,
};

afterEach(() => vi.unstubAllGlobals());

describe('delivery project identity and allowance', () => {
  it('reads only the project authenticated by the delivery key', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        ...BEFORE,
        capabilities: { 'agent.run@1': { units: BEFORE.units, runs: 19 } },
      }),
    );
    vi.stubGlobal('fetch', fetcher);

    expect(await readDeliveryUsage('https://api.example', 'test-key')).toEqual(BEFORE);
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.example/v1/usage',
      expect.objectContaining({ headers: { authorization: 'Bearer test-key' } }),
    );
  });

  it.each([
    { ...BEFORE, projectId: 'not-a-project' },
    { ...BEFORE, day: 'tomorrow' },
    { ...BEFORE, dailyUnitLimit: -1 },
    { ...BEFORE, capabilities: { 'agent.run@1': { units: -1 } } },
  ])('refuses invalid identity or accounting in the usage response', async (usage) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(usage)));
    await expect(readDeliveryUsage('https://api.example', 'test-key')).rejects.toThrow(
      'invalid identity or allowance',
    );
  });

  it('waits for the old data object to adopt the new cap before a paid check', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(BEFORE)
      .mockResolvedValueOnce({ ...BEFORE, dailyUnitLimit: 50_000, units: 19_917 });
    const pause = vi.fn().mockResolvedValue(undefined);

    await expect(
      waitForDeliveryLimit('https://api.example', 'test-key', BEFORE, { read, pause }),
    ).resolves.toMatchObject({ dailyUnitLimit: 50_000, units: 19_917 });
    expect(read).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledOnce();
  });

  it('allows the daily counter to reset while requiring the same project and cap', async () => {
    const read = vi.fn().mockResolvedValue({
      ...BEFORE,
      day: '2026-12-21',
      dailyUnitLimit: 50_000,
      units: 0,
    });
    await expect(
      waitForDeliveryLimit('https://api.example', 'test-key', BEFORE, { read }),
    ).resolves.toMatchObject({ units: 0 });
  });

  it('tolerates a temporary unavailable data object during the code update', async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockResolvedValueOnce({ ...BEFORE, dailyUnitLimit: 50_000 });
    const pause = vi.fn().mockResolvedValue(undefined);
    await expect(
      waitForDeliveryLimit('https://api.example', 'test-key', BEFORE, { read, pause }),
    ).resolves.toMatchObject({ dailyUnitLimit: 50_000 });
    expect(pause).toHaveBeenCalledOnce();
  });

  it.each([
    [{ ...BEFORE, projectId: 'p_1234567890abcdef' }, 'changed project identity'],
    [{ ...BEFORE, units: 1 }, 'moved backwards'],
    [{ ...BEFORE, dailyUnitLimit: 30_000 }, 'changed unexpectedly'],
  ])('stops before a paid check when the live reading %s', async (current, message) => {
    const read = vi.fn().mockResolvedValue(current);
    await expect(
      waitForDeliveryLimit('https://api.example', 'test-key', BEFORE, { read }),
    ).rejects.toThrow(message);
  });

  it('refuses an unchanged cap after a bounded number of observations', async () => {
    const read = vi.fn().mockResolvedValue(BEFORE);
    const pause = vi.fn().mockResolvedValue(undefined);
    await expect(
      waitForDeliveryLimit('https://api.example', 'test-key', BEFORE, {
        read,
        pause,
        attempts: 3,
      }),
    ).rejects.toThrow('did not reach 50000');
    expect(read).toHaveBeenCalledTimes(3);
    expect(pause).toHaveBeenCalledTimes(2);
  });
});
