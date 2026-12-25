// Registered in a process a test starts: TypeScript through tsx, and each module from its sources where
// they exist, as the product's launcher loads them. So what such a process runs is the code under test,
// whether or not a build of the workspace is there, and never an older one.
import { register } from 'node:module';

import { register as registerTsx } from 'tsx/esm/api';

// Registered first so it runs after tsx in the resolve chain and has the last word on conditions.
register('../../bin/source-first.mjs', import.meta.url);
registerTsx();
