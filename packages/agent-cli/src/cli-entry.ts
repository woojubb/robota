import { isSubagentWorkerModeArgv } from '@robota-sdk/agent-subagent-runner';
import { installCliDiagnostics } from './bootstrap-diagnostics.js';
import { installCliCrashPolicy } from './cli-crash-policy.js';
import { startCli } from './cli.js';
import { resolveCliRuntimeContext } from './startup/product-bootstrap.js';
import { describeRefusal } from './startup/refusal-remedy.js';
import { serveInternalRootBroker } from './startup/workspace-root-broker-serve.js';
import { forTerminal } from './terminal-error.js';
import { optionArgv } from './utils/option-argv.js';
import type { IStartCliOptions } from './startup/cli-options-types.js';

/** Launch a host entry with binary diagnostics, crash policy, startup errors and worker dispatch. */
export async function startCliEntry(options: IStartCliOptions = {}): Promise<void> {
  let cliName: string | undefined;
  try {
    const broker = serveInternalRootBroker(process.argv);
    if (broker !== undefined) return await broker;
    const productRuntime = resolveCliRuntimeContext(options);
    cliName = productRuntime.config.identity.cliName;
    installCliDiagnostics(productRuntime.config.identity.cliName);
    installCliCrashPolicy(productRuntime.config.identity.cliName);
    await startCli({ ...options, productRuntime });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const said = cliName === undefined ? reason : describeRefusal(error, cliName);
    process.stderr.write(`${forTerminal(said)}\n`);
    if (isSubagentWorkerModeArgv(optionArgv(process.argv))) process.exitCode = 1;
    else process.exit(1);
  }
}
