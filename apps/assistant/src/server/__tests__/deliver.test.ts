import { describe, expect, it } from 'vitest';

// Plain JavaScript, as the delivery runs it.
import { liveSchema, missingSecrets } from '../../../scripts/readiness.mjs';

describe('what a delivery looks at before it takes the hostname', () => {
  it('takes only an answer that counts who is late for the assistant’s', () => {
    expect(liveSchema({ ok: true, schema: 8, late: 0 })).toBe(8);
    expect(liveSchema({ ok: true, schema: 8, late: 2 })).toBe(8);
    // The visitor service, which had the hostname before, with a store of its own.
    expect(liveSchema({ ok: true, schema: 99 })).toBeUndefined();
    expect(liveSchema({})).toBeUndefined();
  });

  it('names the secrets that are not set, and the one for the live check only where it runs', () => {
    const listed = (...names: string[]) =>
      JSON.stringify(names.map((name) => ({ name, type: 'secret_text' })));
    const all = ['PLATFORM_KEY', 'SESSION_SECRET', 'PUSH_PRIVATE_KEY'];
    expect(missingSecrets(listed(...all), false)).toEqual([]);
    expect(missingSecrets(listed(...all), true)).toEqual(['CHECK_TOKEN']);
    expect(missingSecrets(listed(...all, 'CHECK_TOKEN'), true)).toEqual([]);
    expect(missingSecrets(listed('SESSION_SECRET'), false)).toEqual([
      'PLATFORM_KEY',
      'PUSH_PRIVATE_KEY',
    ]);
    expect(missingSecrets(listed(), false)).toEqual(all);
  });
});
