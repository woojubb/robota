// Optional (PRODUCT_HOOK=on, or auto while agent-cli still pins an agent-product older than 3.9.0):
// resolves @robota-sdk/agent-product to the checkout's workspace source, which has the managed-provider
// pass-through. The checkout is named in this module's own URL (`?repo=<path>`), so the CLI process
// needs no extra environment variable.
import { register } from 'node:module';

const repo = new URL(import.meta.url).searchParams.get('repo');
if (!repo) throw new Error('workspace-product-hook: missing ?repo=<checkout>');
register(new URL('./workspace-product-resolve.mjs', import.meta.url), {
  data: {
    productDir: `${repo}/packages/agent-product`,
    cliParent: `${repo}/packages/agent-cli/src/bin.ts`,
  },
});
