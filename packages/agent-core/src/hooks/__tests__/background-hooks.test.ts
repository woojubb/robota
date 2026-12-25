/**
 * The owner of the hooks nobody awaits says when all of them have ended.
 */
import { describe, expect, it } from 'vitest';

import { BackgroundHooks } from '../background-hooks.js';

interface IGate {
  readonly opened: Promise<void>;
  open(): void;
}

function gate(): IGate {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

describe('BackgroundHooks', () => {
  it('waits for a hook handed over during the wait', async () => {
    const order: string[] = [];
    const first = gate();
    const second = gate();
    const hooks = new BackgroundHooks();
    const alone = new BackgroundHooks();
    hooks.track(
      first.opened.then(() => {
        order.push('first ended');
        hooks.track(second.opened.then(() => order.push('second ended')));
      }),
    );
    alone.track(first.opened.then(() => undefined));

    const settled = hooks.whenSettled().then(() => order.push('settled'));
    const aloneSettled = alone.whenSettled();
    first.open();
    await aloneSettled;
    order.push('second released');
    second.open();
    await settled;

    expect(order).toEqual(['first ended', 'second released', 'second ended', 'settled']);
  });

  it('settles, and never rejects, when a hook fails', async () => {
    const hooks = new BackgroundHooks();
    hooks.track(Promise.reject(new Error('hook boom')));
    await expect(hooks.whenSettled()).resolves.toBeUndefined();
  });

  it('hands each hook to an outer owner too, which then waits for it', async () => {
    const order: string[] = [];
    const inner = gate();
    const outer = new BackgroundHooks();
    const hooks = new BackgroundHooks(outer.track);
    const unrelated = new BackgroundHooks();
    hooks.track(inner.opened.then(() => order.push('hook ended')));

    const settled = outer.whenSettled().then(() => order.push('outer settled'));
    await unrelated.whenSettled();
    order.push('released');
    inner.open();
    await settled;

    expect(order).toEqual(['released', 'hook ended', 'outer settled']);
  });
});
