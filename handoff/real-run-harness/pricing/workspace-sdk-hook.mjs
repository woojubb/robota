// Optional: resolves the named SDK packages to the checkout's workspace source, for a change that a
// published SDK release has not carried yet. Usage (both in this module's own URL, so the CLI process
// needs no extra environment variable):
//   --import file://<here>/workspace-sdk-hook.mjs?repo=<checkout>&packages=agent-ui-terminal,agent-product
// Imports made from inside a mapped package's source resolve as the CLI's own, so agent-core,
// agent-framework and the other SDK packages stay the single published copies the CLI loads.
import { register } from 'node:module';

const url = new URL(import.meta.url);
const repo = url.searchParams.get('repo');
const packages = (url.searchParams.get('packages') ?? '').split(',').filter(Boolean);
if (!repo || packages.length === 0)
  throw new Error('workspace-sdk-hook: needs ?repo=<checkout>&packages=<name>[,<name>]');
register(new URL('./workspace-sdk-resolve.mjs', import.meta.url), {
  data: {
    packageDirs: packages.map((name) => `${repo}/packages/${name}`),
    names: packages.map((name) => `@robota-sdk/${name}`),
    cliParent: `${repo}/packages/agent-cli/src/bin.ts`,
  },
});
