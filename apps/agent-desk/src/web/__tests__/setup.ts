import { HANG_BOUND_MS } from '../../../../../vitest.hang-bound';

// The server's tests run without a document and need none of this.
if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/react');
  // Its waits follow the page's own mutations, so their limit only tells a hang from a slow machine.
  configure({ asyncUtilTimeout: HANG_BOUND_MS / 2 });
}
