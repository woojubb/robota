import { randomBytes } from 'node:crypto';

import { openTab } from './render.mjs';

const TTL = 45_000;
const MAX_RETAINED = 2;
const handle = () => randomBytes(32).toString('hex');

// Only the authenticated executor can reach this port. Every retained tab has a single
// one-use bearer capability. There is no index by URL, user-supplied id or last opened tab.
export function createSessions(now) {
  const held = new Map();
  function take(key) {
    const entry = held.get(key);
    if (entry) {
      held.delete(key);
      clearTimeout(entry.timer);
    }
    return entry;
  }
  async function release(key) {
    await take(key)?.tab.close();
  }
  function retain(tab, targets) {
    const key = handle();
    const expires = now() + TTL;
    const timer = setTimeout(() => void release(key).catch(() => {}), TTL);
    timer.unref();
    held.set(key, { tab, expires, timer, targets });
    return { handle: key, targets };
  }
  async function run({ document, click }, signal) {
    const entry = click ? take(click.handle) : undefined;
    if (click && !entry) return;
    const tab = entry ? entry.tab : await openTab(document, signal);
    let retained = false;
    const stop = () => void tab.close().catch(() => {});
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      let index;
      if (entry) {
        if (entry.expires <= now()) return;
        index = entry.targets.findIndex(({ x, y }) => click.x === x && click.y === y);
        if (index < 0) return;
      }
      const result = entry ? await tab.click(index) : await tab.view();
      signal.throwIfAborted();
      if (!result) return;
      const { targets, ...frame } = result;
      if (targets?.length && held.size < MAX_RETAINED) {
        frame.interaction = retain(tab, targets);
        retained = true;
      }
      return frame;
    } finally {
      signal.removeEventListener('abort', stop);
      if (!retained) await tab.close();
    }
  }
  return { run, release, close: () => Promise.all([...held.keys()].map(release)) };
}
