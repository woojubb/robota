import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import 'tsx/esm';
import './workspace-sdk.mjs';

// The compiled shell owns its asset paths and CommonJS entry point.
createRequire(import.meta.url)(
  fileURLToPath(
    new URL('../../apps/agent-app/node_modules/.cache/workspace-sdk/electron/main.js', import.meta.url),
  ),
);
