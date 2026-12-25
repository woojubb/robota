/**
 * `the product eval <definition>` — the evals-as-code CI gate.
 *
 * Thin CLI wiring around the neutral `@robota-sdk/agent-framework` eval runner (`runEval`): it loads the
 * consumer's eval definition module, builds the default `runFn` from the CLI-resolved provider
 * (settings and host credential resolution → `createAgentRuntime` → `createSessionRunFn`), runs every case, prints a
 * compact report, and returns an EXIT CODE — `0` when the aggregate meets the threshold, `1` otherwise (the
 * CI gate). All scoring/aggregation lives in the framework; agent-cli stays a thin shell.
 *
 * The definition is a JS/ESM module (`.mjs`/`.js`) whose default (or `evalDefinition`) export is an
 * `IEvalDefinition` (`{ cases, metrics, threshold }`); metrics are consumer-supplied functions. A `.ts`
 * definition must be pre-compiled or run through the SDK (`runEval`) directly (see the `agent-eval` example).
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  createAgentRuntime,
  readProviderSettings,
  createSessionRunFn,
  defineEval,
  formatEvalReport,
  runEval,
} from '@robota-sdk/agent-framework';
import { modelStepProviderDefinitions } from '../product/provider-definitions.js';
import { forTerminal } from '../terminal-error.js';
import { createProviderFromConfig } from '@robota-sdk/agent-core';
import type { TProviderDefinition, TProviderCredentialResolver } from '@robota-sdk/agent-core';

import type {
  IEvalDefinition,
  IEvalReport,
  IFrameworkHost,
  IHostSettingsSource,
  TEvalRunFn,
  TSettingsSource,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';

/** Injection seams so the exit-code contract test can run without a live provider. */
export interface IRunEvalDeps {
  /** The platform the default run source's sessions run on; required unless `runFn` is given. */
  host?: IFrameworkHost;
  /** Override the run source (default: built from the CLI-resolved provider). */
  runFn?: TEvalRunFn;
  /** Override definition loading (default: dynamic `import()` of the module path). */
  loadDefinition?: (absPath: string) => Promise<IEvalDefinition>;
  /** Explicit settings layers for the default provider resolver. */
  settingsSources?: readonly TSettingsSource[];
  /** Per-invocation host environment, including values from the explicitly selected config file. */
  environment?: Readonly<Record<string, string | undefined>>;
  /** Initial project decision forwarded to the eval agent runtime. */
  projectAccess?: TWorkspaceProjectAccess;
  resolveProviderCredential?: TProviderCredentialResolver;
  providerDefinitions?: readonly TProviderDefinition[];
}

interface IEvalCommandArgs {
  definitionPath: string | undefined;
  threshold: number | undefined;
  /** `--threshold` was supplied with a missing/non-numeric value — a CI gate must not silently ignore it. */
  thresholdInvalid: boolean;
}

/** The default/`evalDefinition` export shape of a consumer's eval-definition module. */
interface IEvalDefinitionModule {
  default?: IEvalDefinition;
  evalDefinition?: IEvalDefinition;
}

function parseEvalArgs(argv: string[]): IEvalCommandArgs {
  let definitionPath: string | undefined;
  let threshold: number | undefined;
  let thresholdInvalid = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--threshold') {
      const raw = argv[i + 1];
      const parsed = raw !== undefined ? Number.parseFloat(raw) : Number.NaN;
      if (Number.isFinite(parsed)) {
        threshold = parsed;
      } else {
        // A supplied-but-malformed override must fail loudly — silently reverting to the definition's own
        // threshold would gate CI on the wrong bar (a possible false PASS).
        thresholdInvalid = true;
      }
      i++;
    } else if (arg && !arg.startsWith('-') && definitionPath === undefined) {
      definitionPath = arg;
    }
  }
  return { definitionPath, threshold, thresholdInvalid };
}

async function loadEvalDefinition(absPath: string): Promise<IEvalDefinition> {
  // eslint-disable-next-line no-restricted-syntax -- consumer-supplied definition path is unknown at compile time
  const mod = (await import(pathToFileURL(absPath).href)) as IEvalDefinitionModule;
  const candidate = mod.default ?? mod.evalDefinition;
  if (!candidate) {
    throw new Error(
      `eval definition module '${absPath}' has no default (or 'evalDefinition') export`,
    );
  }
  return candidate;
}

/** Build the default `runFn` from the CLI-resolved provider (a live agent run per case). */
async function buildDefaultRunFn(cwd: string, deps: IRunEvalDeps): Promise<TEvalRunFn> {
  const settingsSources =
    deps.settingsSources ??
    (() => {
      throw new Error('Eval startup requires explicit host settings sources.');
    })();
  const definitions =
    deps.providerDefinitions ??
    (() => {
      throw new Error('Eval startup requires explicit provider definitions.');
    })();
  const config = readProviderSettings(settingsSources, {
    providerDefinitions: definitions,
    ...(deps.environment !== undefined ? { env: deps.environment } : {}),
  });
  const resolved =
    deps.resolveProviderCredential === undefined
      ? config
      : await deps.resolveProviderCredential(config);
  // Each case runs a session on the host's own loop, which a managed provider does not serve.
  const provider = createProviderFromConfig(resolved, modelStepProviderDefinitions(definitions));
  const host =
    deps.host ??
    (() => {
      throw new Error('Eval startup requires a framework host.');
    })();
  const runtime = createAgentRuntime({
    host,
    cwd,
    provider,
    userSettingsSources: settingsSources.filter(
      (source): source is IHostSettingsSource => source.kind === 'host',
    ),
    ...(deps.projectAccess === undefined ? {} : { projectAccess: deps.projectAccess }),
  });
  return createSessionRunFn(runtime);
}
// The report is rendered by the shared SDK `formatEvalReport`.

/**
 * Load a definition, run it, print the report, and return the CI exit code (`0` pass / `1` fail). A missing
 * path, an unloadable/invalid definition, or a run error each return `1` — a broken eval IS a gate failure.
 */
export async function runEvalCommand(
  argv: string[],
  cwd: string = process.cwd(),
  deps: IRunEvalDeps = {},
): Promise<number> {
  const args = parseEvalArgs(argv);
  if (!args.definitionPath || args.thresholdInvalid) {
    process.stderr.write('Usage: eval <definition-file> [--threshold <0..1>]\n');
    return 1;
  }

  const absPath = path.resolve(cwd, args.definitionPath);
  let definition: IEvalDefinition;
  try {
    const loaded = await (deps.loadDefinition ?? loadEvalDefinition)(absPath);
    definition = args.threshold !== undefined ? { ...loaded, threshold: args.threshold } : loaded;
    defineEval(definition); // validate early — throws on an empty/invalid definition
  } catch (error) {
    // allow-fallback: an unloadable/invalid eval definition is a terminal gate failure (exit 1), surfaced on stderr
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Failed to load eval definition: ${forTerminal(reason)}\n`);
    return 1;
  }

  let report: IEvalReport;
  try {
    // Build the runFn inside the try so a provider-config error (no provider configured — a common CI case)
    // honors this function's number-return contract instead of rejecting.
    const runFn = deps.runFn ?? (await buildDefaultRunFn(cwd, deps));
    report = await runEval(definition, runFn);
  } catch (error) {
    // allow-fallback: a failed agent run / unconfigured provider is a terminal gate failure (exit 1), on stderr
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Eval run failed: ${forTerminal(reason)}\n`);
    return 1;
  }

  process.stdout.write(formatEvalReport(report));
  return report.passed ? 0 : 1;
}
