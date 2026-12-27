import { isSubagentWorkerModeArgv } from '@robota-sdk/agent-subagent-runner';
import { installCliDiagnostics } from './bootstrap-diagnostics.js';
import { installCliCrashPolicy } from './cli-crash-policy.js';
import { startCli } from './cli.js';
import { exitAfterFlush } from './modes/print-mode.js';
import { leaveUnreadPipesAtExit } from './modes/unread-pipe.js';
import { acpProtocolArgs } from './startup/acp-invocation.js';
import { mcpServeProtocolArgs } from './startup/mcp-serve-invocation.js';
import { resolveCliRuntimeContext } from './startup/product-bootstrap.js';
import { describeRefusal } from './startup/refusal-remedy.js';
import { serveInternalRootBroker } from './startup/workspace-root-broker-serve.js';
import { writeErrorLine } from './terminal-output/for-person.js';
import { streamsFor } from './terminal-output/for-program.js';
import { hasServeOption } from './utils/cli-args.js';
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
    writeErrorLine(said);
    if (isSubagentWorkerModeArgv(optionArgv(process.argv))) process.exitCode = 1;
    else {
      // Whoever started this gets a while to take the reason, where stderr is written without waiting.
      const argv = process.argv.slice(2);
      const protocol = mcpServeProtocolArgs(argv) ?? acpProtocolArgs(argv);
      await exitAfterFlush(1, [streamsFor('flush').stderr], {
        startTimer: options.leaveTimer,
        onLeft: () => undefined,
        ...(protocol || hasServeOption(argv) ? { beforeExit: leaveUnreadPipesAtExit } : {}),
      });
    }
  }
}
