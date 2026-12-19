// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openKept } from '../kept';

describe('what stays on this browser', () => {
  beforeEach(() => localStorage.clear());

  it('keeps unsent words and the draft over a reload', () => {
    openKept('p1').change((kept) => ({ ...kept, draft: 'half a thought' }));
    expect(openKept('p1').read().draft).toBe('half a thought');
  });

  it('drops the words of another person on this browser', () => {
    openKept('p1').change((kept) => ({
      ...kept,
      draft: 'mine',
      words: [{ id: 'a', text: 'mine', at: 'now' }],
    }));
    expect(openKept('p2').read()).toEqual({ draft: '', words: [], shown: [] });
    expect(JSON.stringify({ ...localStorage })).not.toContain('mine');
  });

  it('goes on without a place to keep things, and with one that holds nonsense', () => {
    localStorage.setItem('assistant', '{"person":"p1","words":[{"id":1}],"draft":7}');
    expect(openKept('p1').read()).toEqual({ draft: '', words: [], shown: [] });
    const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    const kept = openKept('p3');
    kept.change((now) => ({ ...now, draft: 'still here' }));
    expect(kept.read().draft).toBe('still here');
    refused.mockRestore();
  });
});
