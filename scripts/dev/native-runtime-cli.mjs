/**
 * The CLI composed with the native runtime: a private, owner-local entry. The published CLI never
 * imports this package; this entry adds the native-runtime provider definition to the built-in ones
 * and starts the CLI with them. Run from source:
 *
 *   pnpm --filter @robota-sdk/agent-provider-native-runtime cli -- --native-root <dir> [CLI arguments]
 *
 * `NATIVE_RUNTIME_ROOT` names the root when the flag is absent.
 */
import { startCliEntry } from '../../packages/agent-cli/src/cli-entry.ts';
import { keepInspectorClosedOnSignal } from '../../packages/agent-cli/src/process-hardening.ts';
import { resolveCliRuntimeContext } from '../../packages/agent-cli/src/startup/product-bootstrap.ts';
import { composeNativeCli } from '../../packages/agent-provider-native-runtime/src/cli-composition.ts';

// The product executable's own policy, which an embedding entry applies for itself: SIGUSR1 must not
// open the Node inspector of a process that holds a credential.
keepInspectorClosedOnSignal();
const productRuntime = resolveCliRuntimeContext({});
const storage =
  productRuntime.conversationMode === 'plain'
    ? {
        userRoot: productRuntime.layout.userRoot,
        sessions: productRuntime.layout.userPaths.sessions,
      }
    : undefined;
const { argv, providerDefinitions } = composeNativeCli(process.argv, process.env, storage);
process.argv.splice(0, process.argv.length, ...argv);
void startCliEntry({ providerDefinitions, productRuntime });
