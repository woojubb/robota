import { configure } from '@testing-library/react';

import { HANG_BOUND_MS } from '../../../../vitest.hang-bound';

// Its waits follow the page's own mutations, so their limit only tells a hang from a slow machine.
configure({ asyncUtilTimeout: HANG_BOUND_MS / 2 });
