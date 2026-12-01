import { describe, expect, it } from 'vitest';

import { verifiedProviderCallUsage } from './provider-call-usage';
import {
  attestProviderEstimatedCost,
  verifiedProviderCallUsage as verifiedProviderCallUsageFromEntry,
} from '../index.js';

import type { TUniversalMessage } from '../interfaces/messages';
import type { IVerifiedProviderCallUsage } from '../index.js';

function message(
  metadata: Record<string, string | number>,
  usage?: Record<string, number>,
): TUniversalMessage {
  return {
    id: 'message',
    role: 'assistant',
    content: 'private response',
    state: 'complete',
    timestamp: new Date(),
    metadata,
    ...(usage && { usage }),
  } as TUniversalMessage;
}

describe('provider-reported usage verification', () => {
  it('is exported from the package entry', () => {
    expect(verifiedProviderCallUsageFromEntry).toBe(verifiedProviderCallUsage);
    const shape: IVerifiedProviderCallUsage = verifiedProviderCallUsageFromEntry(undefined);
    expect(shape).toEqual({ provenance: 'absent' });
  });

  it.each([
    { estimate: 0, expected: 0 },
    { estimate: 0.25, expected: 0.25 },
    { estimate: null, expected: null },
    { estimate: Number.NaN, expected: null },
    { estimate: -1, expected: null },
    { estimate: undefined, expected: undefined },
  ])('only reads request-local estimates and preserves $expected', ({ estimate, expected }) => {
    const reply = message(
      { usageProvenance: 'complete', estimatedCostUsd: 50 },
      { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
    );
    expect(attestProviderEstimatedCost(reply, estimate)).toBe(reply);
    expect(verifiedProviderCallUsage(reply).estimatedCostUsd).toBe(expected);
    expect(verifiedProviderCallUsage(structuredClone(reply))).not.toHaveProperty('estimatedCostUsd');
    expect(verifiedProviderCallUsage(reply)).not.toHaveProperty('billedCostUsd');
  });

  it('accepts a complete attested zero only when both counters and consistent total are present', () => {
    expect(
      verifiedProviderCallUsage(
        message(
          { usageProvenance: 'complete' },
          { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        ),
      ),
    ).toEqual({
      provenance: 'complete',
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    });
  });

  it.each([
    [{ usageProvenance: 'complete' }, { promptTokens: 1, completionTokens: 2, totalTokens: 4 }],
    [{ usageProvenance: 'complete' }, { promptTokens: -1, completionTokens: 2, totalTokens: 1 }],
    [{ usageProvenance: 'complete' }, { promptTokens: 1.5, completionTokens: 2, totalTokens: 3.5 }],
    [
      { usageProvenance: 'complete' },
      {
        promptTokens: 1,
        completionTokens: Number.MAX_SAFE_INTEGER,
        totalTokens: Number.MAX_SAFE_INTEGER,
      },
    ],
  ] as const)('rejects inconsistent or unsafe complete counts', (metadata, usage) => {
    expect(verifiedProviderCallUsage(message(metadata, usage))).toEqual({ provenance: 'absent' });
  });

  it('never treats defaulted or partial counters as complete', () => {
    expect(
      verifiedProviderCallUsage(
        message({}, { promptTokens: 0, completionTokens: 0, totalTokens: 0 }),
      ),
    ).toEqual({ provenance: 'absent' });
    expect(
      verifiedProviderCallUsage(
        message(
          { usageProvenance: 'partial' },
          { promptTokens: 1, completionTokens: 0, totalTokens: 1 },
        ),
      ),
    ).toEqual({ provenance: 'partial' });
  });

  it('carries an attested cache read that is part of the prompt, and drops one that is not', () => {
    expect(
      verifiedProviderCallUsage(
        message(
          { usageProvenance: 'complete' },
          { promptTokens: 1000, completionTokens: 20, totalTokens: 1020, cacheReadTokens: 800 },
        ),
      ),
    ).toEqual({
      provenance: 'complete',
      promptTokens: 1000,
      completionTokens: 20,
      totalTokens: 1020,
      cacheReadTokens: 800,
    });
    expect(
      verifiedProviderCallUsage(
        message(
          { usageProvenance: 'complete' },
          { promptTokens: 10, completionTokens: 2, totalTokens: 12, cacheReadTokens: 11 },
        ),
      ),
    ).toEqual({
      provenance: 'complete',
      promptTokens: 10,
      completionTokens: 2,
      totalTokens: 12,
    });
  });

  it('carries an attested cache write beside the read, and drops both when together they exceed the prompt', () => {
    expect(
      verifiedProviderCallUsage(
        message(
          { usageProvenance: 'complete' },
          {
            promptTokens: 1000,
            completionTokens: 20,
            totalTokens: 1020,
            cacheReadTokens: 600,
            cacheWriteTokens: 400,
          },
        ),
      ),
    ).toMatchObject({ cacheReadTokens: 600, cacheWriteTokens: 400 });

    const inconsistent = verifiedProviderCallUsage(
      message(
        { usageProvenance: 'complete' },
        {
          promptTokens: 1000,
          completionTokens: 20,
          totalTokens: 1020,
          cacheReadTokens: 600,
          cacheWriteTokens: 401,
        },
      ),
    );
    expect(inconsistent).toEqual({
      provenance: 'complete',
      promptTokens: 1000,
      completionTokens: 20,
      totalTokens: 1020,
    });

    expect(
      verifiedProviderCallUsage(
        message(
          { usageProvenance: 'complete' },
          { promptTokens: 10, completionTokens: 2, totalTokens: 12, cacheWriteTokens: -1 },
        ),
      ),
    ).not.toHaveProperty('cacheWriteTokens');
  });
});
