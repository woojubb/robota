import { SECURE_SURFACES, startListener, startWorkspaceRootBroker } from '@robota-sdk/agent-local-host';
import { isSubagentWorkerModeArgv } from '@robota-sdk/agent-subagent-runner';
import { installCliDiagnostics } from './bootstrap-diagnostics.js';
import { installCliCrashPolicy } from './cli-crash-policy.js';
import { startCli } from './cli.js';
import { resolveCliRuntimeContext } from './startup/product-bootstrap.js';
import { describeRefusal } from './startup/refusal-remedy.js';
import { optionArgv } from './utils/option-argv.js';
import { productSecureMode } from './product/session-sealing.js';
import type { IStartCliOptions } from './startup/cli-options-types.js';

/** Launch a host entry with binary diagnostics, crash policy, startup errors and worker dispatch. */
export async function startCliEntry(options: IStartCliOptions = {}): Promise<void> {
  let cliName: string | undefined;
  try {
    // Compiled Bun adds platform-specific leading argv entries. Our internal launch always puts
    // the marker and its three arguments last, regardless of how the executable names itself.
    const brokerArgIndex = process.argv.length - 4;
    if (brokerArgIndex >= 1 && process.argv[brokerArgIndex] === '--internal-root-broker' &&
        process.argv[brokerArgIndex + 1] !== undefined) {
      await startListener(SECURE_SURFACES['control-socket'], productSecureMode(resolveCliRuntimeContext(options)), () =>
        startWorkspaceRootBroker(
          process.argv[brokerArgIndex + 1], process.argv[brokerArgIndex + 2],
          process.argv[brokerArgIndex + 3],
        ),
      );
      process.send?.('ready');
      return;
    }
    const productRuntime = resolveCliRuntimeContext(options);
    cliName = productRuntime.config.identity.cliName;
    installCliDiagnostics(productRuntime.config.identity.cliName);
    installCliCrashPolicy(productRuntime.config.identity.cliName);
    await startCli({ ...options, productRuntime });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${cliName === undefined ? reason : describeRefusal(error, cliName)}\n`);
    if (isSubagentWorkerModeArgv(optionArgv(process.argv))) process.exitCode = 1;
    else process.exit(1);
  }
}
