// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openKept } from '../kept';

describe('what stays on this browser', () => {
  beforeEach(() => localStorage.clear());

  it('keeps unsent words and the draft over a reload', () => {
    openKept('p1').change((kept) => ({ ...kept, draft: 'half a thought' }));
    expect(openKept('p1').read().draft).toBe('half a thought');
  });

  it('keeps the words of each person apart, so that nobody overwrites the other', () => {
    const [one, two] = [openKept('p1'), openKept('p2')];
    one.change((kept) => ({ ...kept, draft: 'of the first' }));
    two.change((kept) => ({ ...kept, draft: 'of the second' }));
    expect([openKept('p1').read().draft, openKept('p2').read().draft]).toEqual([
      'of the first',
      'of the second',
    ]);
  });

  it('leaves nothing of a person who signed out, also when something still arrives for them', () => {
    const [one, two] = [openKept('p1'), openKept('p2')];
    one.change((kept) => ({ ...kept, draft: 'of the first' }));
    two.change((kept) => ({ ...kept, draft: 'of the second' }));
    one.clear();
    one.change((kept) => ({ ...kept, shown: [1] }));
    expect(JSON.stringify({ ...localStorage })).not.toContain('first');
    expect(Object.keys(localStorage)).toEqual(['assistant:p2']);
  });

  it('goes on without a place to keep things, and with one that holds nonsense', () => {
    localStorage.setItem('assistant:p1', '{"words":[{"id":1}],"draft":7}');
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
