#!/usr/bin/env node
import {
  installProductChildSessions,
  installProductProcessEnvironment,
} from './product/process-environment.js';
/** The desktop's presentation-free executable. */
import { isSubagentWorkerModeArgv, runSubagentWorkerMain } from '@robota-sdk/agent-subagent-runner';
import { createDefaultBackgroundTaskRunners } from '@robota-sdk/agent-executor/node';
import { createNodeFrameworkHost } from '@robota-sdk/agent-framework/node';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';

import { installCliDiagnostics } from './bootstrap-diagnostics.js';
import { leaveServePipesWhenIdle } from './modes/unread-pipe.js';
import { hardenProductProcess } from './process-hardening.js';
import { serveInternalRootBroker } from './startup/workspace-root-broker-serve.js';
import { resolveCliRuntimeContext } from './startup/product-bootstrap.js';
import { startCliCore } from './cli-core.js';
import { createHeadlessWorkerComposition, headlessStartOptions } from './headless-composition.js';
import { parseCliArgs } from './utils/cli-args.js';
import { optionArgv } from './utils/option-argv.js';
import { assertLocalWorkerPosture } from './hosted/hosted-runtime-config.js';
import { assertProductConversationLaunch } from './product/session-sealing.js';
import { writeForProgram } from './terminal-output/for-program.js';

// Same first step as the CLI executable: this executable is its own entry, and so is its worker child.
hardenProductProcess();
leaveServePipesWhenIdle(process.argv.slice(2));

function reportFailure(error: unknown): void {
  writeForProgram('launcher-log', `${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

// The compiled host re-enters its own executable to serve the workspace trust store.
const broker = serveInternalRootBroker(process.argv);
if (broker !== undefined) {
  void broker.catch(reportFailure);
} else if (isSubagentWorkerModeArgv(optionArgv(process.argv))) {
  // The served parent's child re-executes process.execPath; this private route must survive bundling.
  try {
    const runtime = resolveCliRuntimeContext(headlessStartOptions);
    assertProductConversationLaunch(runtime, process.argv);
    installProductProcessEnvironment(runtime);
    installProductChildSessions(runtime);
    installCliDiagnostics(runtime.config.identity.cliName);
    assertLocalWorkerPosture(runtime.environment);
    runSubagentWorkerMain(createHeadlessWorkerComposition(runtime));
  } catch (error) {
    reportFailure(error);
  }
} else {
  try {
    const productRuntime = resolveCliRuntimeContext(headlessStartOptions);
    assertProductConversationLaunch(productRuntime, process.argv);
    installProductProcessEnvironment(productRuntime);
    installProductChildSessions(productRuntime);
    installCliDiagnostics(productRuntime.config.identity.cliName);
    const args = parseCliArgs();
    if (
      !args.serve ||
      args.printMode ||
      args.goal !== undefined ||
      args.positional.length > 0 ||
      args.reset ||
      args.configure ||
      args.configureProvider !== undefined ||
      args.checkUpdate ||
      args.help ||
      args.version
    ) {
      writeForProgram('launcher-log', 'This headless runtime accepts only --serve.\n');
      process.exitCode = 2;
    } else {
      startCliCore(
        { ...headlessStartOptions, productRuntime },
        createNodeFrameworkHost({ createDefaultTools }),
        createDefaultBackgroundTaskRunners,
      ).catch(reportFailure);
    }
  } catch (error) {
    writeForProgram('launcher-log', `${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
