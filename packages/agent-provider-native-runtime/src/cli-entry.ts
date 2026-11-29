/**
 * The CLI composed with the native runtime: a private, owner-local entry. The published CLI never
 * imports this package; this entry adds the native-runtime provider definition to the built-in ones
 * and starts the CLI with them. Run from source:
 *
 *   pnpm --filter @robota-sdk/agent-provider-native-runtime cli -- --native-root <dir> [CLI arguments]
 *
 * `NATIVE_RUNTIME_ROOT` names the root when the flag is absent; see docs/README.md.
 */
import { startCliEntry } from '@robota-sdk/agent-cli';

import { composeNativeCli } from './cli-composition.js';

const { argv, providerDefinitions } = composeNativeCli(process.argv, process.env);
process.argv.splice(0, process.argv.length, ...argv);
// The product executable's own policy, which an embedding entry applies for itself: SIGUSR1 must not
// open the Node inspector of a process that holds a credential.
if (process.platform !== 'win32') process.on('SIGUSR1', () => undefined);
void startCliEntry({ providerDefinitions });
