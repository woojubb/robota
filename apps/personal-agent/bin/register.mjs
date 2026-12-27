import { register } from 'node:module';

import { register as registerTsx } from 'tsx/esm/api';

// Registered first so it runs after tsx in the resolve chain and has the last word on conditions.
register('./source-first.mjs', import.meta.url);
registerTsx();
