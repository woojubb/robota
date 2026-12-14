/**
 * The CLI composed with the native runtime: a private, owner-local source entry. It can bind a
 * synthetic loopback fixture outside normal provider settings. Run from source:
 *
 *   pnpm --filter @robota-sdk/agent-provider-native-runtime cli -- --native-root <dir> [CLI arguments]
 *
 * `NATIVE_RUNTIME_ROOT` names the root when the flag is absent. `NATIVE_RUNTIME_LOOPBACK_ENDPOINT`
 * and `NATIVE_RUNTIME_LOOPBACK_TOKEN` name the fixture; both leave the environment at startup.
 */
import { startCliEntry } from '../../packages/agent-cli/src/cli-entry.ts';
import { keepInspectorClosedOnSignal } from '../../packages/agent-cli/src/process-hardening.ts';
import { resolveCliRuntimeContext } from '../../packages/agent-cli/src/startup/product-bootstrap.ts';
import { createNativeRuntimeProviderDefinition } from '../../packages/agent-provider-native-runtime/src/provider-definition.ts';

const ROOT_FLAG = '--native-root';
const ROOT_ENV = 'NATIVE_RUNTIME_ROOT';
const FIXTURE_ENDPOINT_ENV = 'NATIVE_RUNTIME_LOOPBACK_ENDPOINT';
const FIXTURE_TOKEN_ENV = 'NATIVE_RUNTIME_LOOPBACK_TOKEN';

// The product executable's own policy, which an embedding entry applies for itself: SIGUSR1 must not
// open the Node inspector of a process that holds a credential.
keepInspectorClosedOnSignal();
const endpoint = process.env[FIXTURE_ENDPOINT_ENV];
const credential = process.env[FIXTURE_TOKEN_ENV];
delete process.env[FIXTURE_ENDPOINT_ENV];
delete process.env[FIXTURE_TOKEN_ENV];
if ((endpoint === undefined) !== (credential === undefined))
  throw new Error('Set both native loopback fixture environment variables.');
const loopbackFixture =
  endpoint !== undefined && credential !== undefined
    ? { endpoint, credential, credentialEnv: FIXTURE_TOKEN_ENV }
    : undefined;

// The root flag is this entry's, not the CLI's: it leaves the arguments the CLI parses.
const argv = [];
let flagRoot;
for (let index = 0; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (argument === ROOT_FLAG) {
    flagRoot = process.argv[index + 1];
    index += 1;
  } else if (argument.startsWith(`${ROOT_FLAG}=`)) flagRoot = argument.slice(ROOT_FLAG.length + 1);
  else argv.push(argument);
}
const root = flagRoot ?? process.env[ROOT_ENV];

// This entry always offers the native runtime, bound to that root, with the fixture and a stderr
// sink. A missing root is refused when a profile of the native type is built, not here.
const providerAdditions = {
  definitions: ({ connectionDirectory }) => [
    createNativeRuntimeProviderDefinition({
      nativeRoot: root === undefined || root.trim() === '' ? undefined : root,
      maxLiveConnections: 4,
      hints: {
        missingRoot: `pass ${ROOT_FLAG} <dir> or set ${ROOT_ENV}`,
        install:
          'install it with `pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>`',
      },
      ...(connectionDirectory === undefined ? {} : { restartStorage: connectionDirectory }),
      ...(loopbackFixture === undefined ? {} : { loopbackFixture }),
      // The owner's own terminal is where a failed native start can be diagnosed.
      onStderr: (text) => process.stderr.write(`native-runtime: ${text}`),
    }),
  ],
  childEnvironment: [ROOT_ENV],
};
const productRuntime = resolveCliRuntimeContext({ providerAdditions });
process.argv.splice(0, process.argv.length, ...argv);
void startCliEntry({ providerAdditions, productRuntime });
