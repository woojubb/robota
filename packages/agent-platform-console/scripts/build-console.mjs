import { writeFileSync } from 'node:fs';

import { generatedPath, renderConsoleModule } from './console-assets.mjs';

writeFileSync(generatedPath, (await renderConsoleModule()).source);
