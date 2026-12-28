import { describe, expect, it, vi } from 'vitest';
import { LookupUnavailableError, routeLookup } from '../lookup-router.js';

const request = { capability: 'observation' as const, signal: new AbortController().signal };
const a = { id: 'A', capability: request.capability, run: async () => 4 };
const b = { id: 'B', capability: request.capability, run: async () => 3.7 };

describe('read provider routing', () => {
  it('can choose a different station without requiring equal readings', async () => {
    expect(await routeLookup([a, b], request)).toBe(4);
    expect(await routeLookup([b, a], request)).toBe(3.7);
    for (const [sample, temperature] of [
      [0.89, 4],
      [0.9, 3.7],
    ] as const)
      expect(
        await routeLookup([{ ...a, weight: 9 }, b], { ...request, strategy: 'weighted', sample }),
      ).toBe(temperature);
  });
  it('has no forecast fallback for an observation, even after errors or missing readings', async () => {
    const forecast = vi.fn(async () => 5);
    await expect(
      routeLookup(
        [
          {
            ...a,
            run: async () => {
              throw new Error('private');
            },
          },
          { ...b, run: async () => NaN },
          { capability: 'forecast', id: 'C', run: forecast },
        ],
        { ...request, accept: Number.isFinite },
      ),
    ).rejects.toBeInstanceOf(LookupUnavailableError);
    expect(forecast).not.toHaveBeenCalled();
  });
  it('skips disabled providers, bounds retries and never repeats a provider', async () => {
    const fail = vi.fn(async () => {
      throw new Error('private');
    });
    await expect(
      routeLookup(
        [
          { ...a, run: fail },
          { ...a, run: fail },
          { ...b, weight: 0 },
        ],
        request,
      ),
    ).rejects.toThrow('Lookup unavailable');
    expect(fail).toHaveBeenCalledTimes(1);
    await expect(
      routeLookup([{ ...a, run: fail }, b], { ...request, maxAttempts: 1 }),
    ).rejects.toThrow('Lookup unavailable');
    expect(await routeLookup([{ ...a, run: fail }, b], request)).toBe(3.7);
  });
  it('does not use late results or contact the next provider on cancellation', async () => {
    const next = vi.fn(b.run);
    const controller = new AbortController();
    await expect(
      routeLookup(
        [
          {
            ...a,
            run: async () => {
              controller.abort();
              return 0;
            },
          },
          { ...b, run: next },
        ],
        { ...request, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(next).not.toHaveBeenCalled();
  });
});
