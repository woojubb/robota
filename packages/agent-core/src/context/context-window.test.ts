import { describe, expect, it, vi } from 'vitest';

import { resolveContextWindow } from './context-window';

describe('resolveContextWindow', () => {
  it('prefers the host budget over what the provider declares', () => {
    const modelLimits = vi.fn(() => ({ contextWindow: 1_000_000 }));
    expect(resolveContextWindow(50_000, { modelLimits }, 'm', 'run-1')).toBe(50_000);
    expect(modelLimits).not.toHaveBeenCalled();
  });

  it('asks the provider with the model and the run identity', () => {
    const modelLimits = vi.fn(() => ({ contextWindow: 1_000_000 }));
    expect(resolveContextWindow(undefined, { modelLimits }, 'm', 'run-1')).toBe(1_000_000);
    expect(modelLimits).toHaveBeenCalledWith('m', 'run-1');
  });

  it('is undefined when nobody states or declares a window', () => {
    expect(resolveContextWindow(undefined, undefined, 'm')).toBeUndefined();
    expect(resolveContextWindow(undefined, {}, 'm')).toBeUndefined();
    expect(resolveContextWindow(undefined, { modelLimits: () => undefined }, 'm')).toBeUndefined();
    expect(
      resolveContextWindow(undefined, { modelLimits: () => ({ maxOutput: 4_096 }) }, 'm'),
    ).toBeUndefined();
  });

  it('plans against the most input the model accepts where that is less than its window', () => {
    const declares = (contextWindow: number | undefined, maxInput: number) => ({
      modelLimits: () => ({ ...(contextWindow !== undefined && { contextWindow }), maxInput }),
    });
    expect(resolveContextWindow(undefined, declares(400_000, 272_000), 'm')).toBe(272_000);
    expect(resolveContextWindow(undefined, declares(200_000, 272_000), 'm')).toBe(200_000);
    expect(resolveContextWindow(undefined, declares(undefined, 272_000), 'm')).toBe(272_000);
    expect(resolveContextWindow(300_000, declares(400_000, 272_000), 'm')).toBe(300_000);
  });

  it('treats a non-positive or non-finite number as no statement', () => {
    expect(resolveContextWindow(0, { modelLimits: () => ({ contextWindow: 9_000 }) }, 'm')).toBe(
      9_000,
    );
    expect(
      resolveContextWindow(undefined, { modelLimits: () => ({ contextWindow: -1 }) }, 'm'),
    ).toBe(undefined);
  });
});
