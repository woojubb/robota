/**
 * The CLI composed with the native runtime: a private, owner-local source entry. It can bind a
 * synthetic loopback fixture outside normal provider settings. Run from source:
 *
 *   pnpm --filter @robota-sdk/agent-provider-native-runtime cli -- --native-root <dir> [CLI arguments]
 *
 * `NATIVE_RUNTIME_ROOT` names the root when the flag is absent.
 */
import { startCliEntry } from '../../packages/agent-cli/src/cli-entry.ts';
import { keepInspectorClosedOnSignal } from '../../packages/agent-cli/src/process-hardening.ts';
import { resolveCliRuntimeContext } from '../../packages/agent-cli/src/startup/product-bootstrap.ts';
import { composeNativeCli } from '../../packages/agent-provider-native-runtime/src/cli-composition.ts';
import {
  NATIVE_RUNTIME_LOOPBACK_ENDPOINT_ENV,
  NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV,
} from '../../packages/agent-cli/src/product/command-environment.ts';

// The product executable's own policy, which an embedding entry applies for itself: SIGUSR1 must not
// open the Node inspector of a process that holds a credential.
keepInspectorClosedOnSignal();
const endpoint = process.env[NATIVE_RUNTIME_LOOPBACK_ENDPOINT_ENV];
const credential = process.env[NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV];
delete process.env[NATIVE_RUNTIME_LOOPBACK_ENDPOINT_ENV];
delete process.env[NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV];
if ((endpoint === undefined) !== (credential === undefined))
  throw new Error('Set both native loopback fixture environment variables.');
const loopbackFixture = endpoint !== undefined && credential !== undefined
  ? { endpoint, credential, credentialEnv: NATIVE_RUNTIME_LOOPBACK_TOKEN_ENV }
  : undefined;
const productRuntime = resolveCliRuntimeContext({});
const storage =
  productRuntime.conversationMode === 'plain'
    ? {
        userRoot: productRuntime.layout.userRoot,
        sessions: productRuntime.layout.userPaths.sessions,
      }
    : undefined;
const { argv, providerDefinitions } = composeNativeCli(process.argv, process.env, storage, loopbackFixture);
process.argv.splice(0, process.argv.length, ...argv);
void startCliEntry({ providerDefinitions, productRuntime });
