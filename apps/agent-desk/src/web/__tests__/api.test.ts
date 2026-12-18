import { afterEach, describe, expect, it, vi } from 'vitest';

import { call } from '../api';

const answer = (status: number, body: string) =>
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
const refusal = (code: string) => JSON.stringify({ error: { code, message: '' } });

describe('call', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Only then may the same request be repeated: otherwise the server said what became of it.
  it.each([
    [503, refusal('unavailable'), 'unavailable', true],
    [502, '<html>Bad gateway</html>', 'unavailable', true],
    [200, '{"id":"cut of', 'offline', true],
    [429, refusal('busy'), 'busy', false],
    [400, refusal('invalid'), 'invalid', false],
  ])('tells whether an answer was lost: %i %s', async (status, body, code, lost) => {
    answer(status, body);
    await expect(call('POST', '/x')).rejects.toMatchObject({ code, lost });
  });

  it('counts no answer at all as lost', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
    await expect(call('POST', '/x')).rejects.toMatchObject({ code: 'offline', lost: true });
  });
});
