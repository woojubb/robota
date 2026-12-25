import { afterEach } from 'vitest';

import { HANG_BOUND_MS } from '../../vitest.hang-bound';

// Many suites here run without a document and need none of this.
if (typeof document !== 'undefined') {
  const { cleanup, configure } = await import('@testing-library/react');
  // Its waits follow the page's own mutations, so their limit only tells a hang from a slow machine.
  configure({ asyncUtilTimeout: HANG_BOUND_MS / 2 });
  // Testing Library does this by itself only where `afterEach` is a global.
  afterEach(cleanup);
}
