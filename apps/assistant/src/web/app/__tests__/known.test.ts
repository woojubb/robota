import { describe, expect, it } from 'vitest';

import { fromStart, withChanges, withOlder } from '../known';
import { changes, item, start } from './person';

const positions = (known: { items: readonly { pos: number }[] }) =>
  known.items.map(({ pos }) => pos);

describe('what the page knows', () => {
  it('counts request time against browser previews and does not extend them on a replay', () => {
    const now = performance.now();
    const browser = [{ person: 'p1', turn: 't', remainingMs: 5000, frames: [] }];
    const first = fromStart({ ...start({ browser }), requestedAt: now - 1500 });
    expect(first.browser?.[0]?.expiresAt).toBeCloseTo(now + 3500);
    const next = withChanges(first, changes({ browser }), now);
    expect(next.browser?.[0]?.expiresAt).toBeCloseTo(now + 3500);
    expect(withChanges(next, changes({ browser }), now - 6000).browser).toBeUndefined();
  });

  it('puts new and changed items in their place by position', () => {
    const before = fromStart(start({ items: [item(4), item(2)] }));
    const after = withChanges(before, changes({ items: [item(6), item(4, { text: 'changed' })] }));
    expect(positions(after)).toEqual([2, 4, 6]);
    expect(after.items[1]?.text).toBe('changed');
    expect(after.items[0]).toBe(before.items[0]);
  });

  it('drops what was removed elsewhere', () => {
    const before = fromStart(start({ items: [item(1), item(2)] }));
    const after = withChanges(before, changes({ items: [item(1, { who: 'gone', text: '' })] }));
    expect(positions(after)).toEqual([2]);
  });

  it('leaves out a change far above what was loaded, so that the conversation has no hole', () => {
    const before = fromStart(start({ items: [item(50), item(51)], more: true }));
    expect(positions(withChanges(before, changes({ items: [item(3)] })))).toEqual([50, 51]);
    const whole = withOlder(before, { items: [item(3), item(49)], more: false });
    expect(positions(whole)).toEqual([3, 49, 50, 51]);
    expect(whole.more).toBe(false);
  });

  it('keeps a change to an item that is only being loaded, and a removal too', () => {
    const before = fromStart(start({ items: [item(50)], more: true }));
    const meanwhile = withChanges(
      before,
      changes({ items: [item(48, { text: 'changed' }), item(47, { who: 'gone' }), item(3)] }),
    );
    const older = { items: [item(47), item(48, { text: 'as it was' }), item(49)], more: true };
    const after = withOlder(meanwhile, older);
    expect(after.items.map(({ pos, text }) => [pos, text])).toEqual([
      [48, 'changed'],
      [49, 'words 49'],
      [50, 'words 50'],
    ]);
    expect(positions(withOlder(after, { items: [item(2)], more: false }))).toEqual([
      2, 3, 48, 49, 50,
    ]);
  });

  it('forgets the turn and what comes next when the server no longer names them', () => {
    const before = fromStart(
      start({ turn: { id: 't', state: 'working' }, next: { title: 'a', at: 'b' } }),
    );
    const after = withChanges(before, changes());
    expect(after.turn).toBeUndefined();
    expect(after.next).toBeUndefined();
    expect(after.rev).toBe(11);
  });
});
