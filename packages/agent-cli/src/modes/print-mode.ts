import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type {
  IAIProvider,
  IToolWithEventService,
  TExecutionProvider,
  TProviderCredentialResolver,
  TProviderOwnership,
} from '@robota-sdk/agent-core';
import type { IPresetSurfaceOptions } from '../startup/preset-surface-options.js';
import type {
  IEditCheckpointStore,
  IAgentDefinition,
  IFrameworkHost,
  ICreateSessionOptions,
  ICommandHostAdapters,
  ICommandModule,
  IOrgPolicy,
  IProviderErrorGuidance,
  ILivePromptTracePort,
  IProjectSettingsPath,
  IHostSettingsSource,
  IContributionSource,
  ISkillRootDescriptor,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import type { createProjectSessionStore } from '@robota-sdk/agent-framework/node';
import { HeadlessInteractionChannel } from '@robota-sdk/agent-framework';
import { presetSessionFields } from '../startup/preset-session-fields.js';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';
import type { IBackgroundTaskRunner } from '@robota-sdk/agent-executor';
import type { createChildProcessSubagentRunnerFactory } from '@robota-sdk/agent-subagent-runner';
import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IMemorySessionOptions } from '../startup/memory-enablement.js';
import {
  areSessionLoopsDisabled,
  createLoopDefaultPromptResolver,
} from '../startup/loop-options.js';
import { runShellCommand } from '../startup/shell-exec.js';
import { commandEnvironment } from '../product/command-environment.js';

/**
 * The tool surface the kernel overlay resolved. `additionalTools` carries the capability packs'
 * tools; `defaultTools` REPLACES `agent-framework`'s `createDefaultTools()` tier (`the product` passes an empty
 * array, so its packs are the sole source of tools).
 */
export interface IPrintModeToolOptions {
  additionalTools?: IToolWithEventService[];
  defaultTools?: readonly IToolWithEventService[];
  sandboxClient?: ISandboxClient;
  toolExecutionPolicy?: ICreateSessionOptions['toolExecutionPolicy'];
}

export interface IPrintModeSessionResolution {
  /** Session id resolved by the CLI from -c/-r (undefined starts a new session). */
  resumeSessionId?: string;
  /** Fork the resumed session into a new independent session (--fork-session). */
  forkSession?: boolean;
}

/** What a managed provider's print run needs besides the provider; absent for a model-step run with no journal. */
export interface IPrintModeManagedRun {
  readonly executionJournals?: IExecutionJournalStore;
  readonly helperProvider?: IAIProvider;
  /** `'borrowed'`: the caller closes the provider, never the session. */
  readonly providerOwnership?: TProviderOwnership;
}

/** Preset-resolved identity/persona the thin-shell CLI forwards into the headless session. */
/**
 * ONE declaration. This used to be a hand-written copy of `IPresetSurfaceOptions`, and the
 * two had already drifted — `model` was declared here and on neither of the other two surfaces,
 * which is the drift one shared declaration prevents.
 *
 * `Partial` because a caller may supply none of it; the shared type states which fields exist, this
 * states only that they are all optional here.
 */
export type IPrintModePresetOptions = Partial<IPresetSurfaceOptions>;

export async function runPrintMode(
  productRuntime: ICliRuntimeContext,
  host: IFrameworkHost,
  cwd: string,
  args: IParsedCliArgs,
  provider: TExecutionProvider,
  sessionStore: ReturnType<typeof createProjectSessionStore>,
  backgroundTaskRunners: IBackgroundTaskRunner[],
  subagentRunnerFactory: ReturnType<typeof createChildProcessSubagentRunnerFactory>,
  /** Composition-root-contributed subagent definitions (merged pack subagents). */
  agentDefinitions: readonly IAgentDefinition[],
  /** The kernel-resolved tool surface (pack tools + the replaced framework default tier). */
  toolOptions: IPrintModeToolOptions,
  commandModules: readonly ICommandModule[],
  commandHostAdapters: ICommandHostAdapters,
  sessionResolution: IPrintModeSessionResolution = {},
  presetOptions: IPrintModePresetOptions = {},
  memorySessionOptions: IMemorySessionOptions = {},
  projectAccess?: TWorkspaceProjectAccess,
  beforeExit?: () => Promise<void>,
  orgPolicy?: IOrgPolicy,
  providerErrorGuidance?: IProviderErrorGuidance,
  agentDefinitionRoots?: readonly string[],
  pluginDirectories?: { readonly user?: string; readonly project?: string },
  projectSettingsPaths?: readonly IProjectSettingsPath[],
  userSettingsSources?: readonly IHostSettingsSource[],
  contributionSources?: readonly IContributionSource[],
  skillRoots?: readonly ISkillRootDescriptor[],
  taskContext?: { readonly enabled?: boolean; readonly dir?: string },
  promptFileReferenceTag?: string,
  modelCommandToolPrefix?: string,
  subagentHookEnvironmentNames?: ICreateSessionOptions['subagentHookEnvironmentNames'],
  observerFailureWarningCode?: ICreateSessionOptions['observerFailureWarningCode'],
  commandHookShell?: string,
  livePromptTrace?: ILivePromptTracePort,
  /** A print run checkpoints its edits like any session, so resuming it can rewind them. */
  editCheckpointStore?: IEditCheckpointStore,
  resolveProviderCredential?: TProviderCredentialResolver,
  /** The journal and helper a managed provider's run needs, from `composeManagedRun`. */
  managedRun: IPrintModeManagedRun = {},
): Promise<void> {
  const goalObjective = args.goal?.trim();
  let prompt = args.positional.join(' ').trim();

  if (!goalObjective && !prompt && !process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer);
    }
    prompt = Buffer.concat(chunks).toString('utf-8').trim();
  }

  if (!goalObjective && !prompt) {
    process.stderr.write('Print mode (-p) requires a prompt argument (or --goal <objective>).\n');
    await beforeExit?.();
    process.exit(1);
  }

  // Print-mode process adapter. Print mode ALWAYS exits when the run
  // completes (the exit-code contract below), so a host-executed exit action is satisfied by the
  // mode itself — nothing extra to do. A restart cannot be performed headlessly; it is surfaced
  // explicitly (never a silent skip).
  commandHostAdapters.process = {
    requestExit: () => {
      /* satisfied by the end-of-run process.exit(channel.getExitCode()) contract */
    },
    requestRestart: (_reason, message) => {
      process.stderr.write(
        `Restart requested (${message}) — print mode cannot restart itself; run the command again.\n`,
      );
    },
  };

  const channel = new HeadlessInteractionChannel({
    host,
    cwd,
    ...(livePromptTrace ? { livePromptTrace } : {}),
    provider,
    ...(managedRun.executionJournals !== undefined
      ? { executionJournals: managedRun.executionJournals }
      : {}),
    ...(managedRun.helperProvider !== undefined
      ? { helperProvider: managedRun.helperProvider }
      : {}),
    ...(managedRun.providerOwnership !== undefined
      ? { providerOwnership: managedRun.providerOwnership }
      : {}),
    shellExec: (command, env) =>
      runShellCommand(command, commandEnvironment(productRuntime.environment), env),
    ...(providerErrorGuidance !== undefined ? { providerErrorGuidance } : {}),
    ...(promptFileReferenceTag !== undefined ? { promptFileReferenceTag } : {}),
    ...(modelCommandToolPrefix !== undefined ? { modelCommandToolPrefix } : {}),
    ...(subagentHookEnvironmentNames !== undefined ? { subagentHookEnvironmentNames } : {}),
    ...(observerFailureWarningCode !== undefined ? { observerFailureWarningCode } : {}),
    ...(commandHookShell !== undefined ? { commandHookShell } : {}),
    ...(orgPolicy !== undefined ? { orgPolicy } : {}),
    ...(resolveProviderCredential === undefined ? {} : { resolveProviderCredential }),
    ...(projectAccess !== undefined ? { projectAccess } : {}),
    ...(projectSettingsPaths !== undefined ? { projectSettingsPaths } : {}),
    ...(userSettingsSources !== undefined ? { userSettingsSources } : {}),
    environment: productRuntime.environment,
    ...(contributionSources !== undefined ? { contributionSources } : {}),
    ...(skillRoots !== undefined ? { skillRoots } : {}),
    ...(taskContext !== undefined ? { taskContext } : {}),
    output: { stdout: process.stdout, stderr: process.stderr },
    outputFormat: args.outputFormat ?? 'text',
    // Forward the resolved model so `--model` takes effect (an invalid model then surfaces the
    // provider's error and a non-zero exit, instead of a silent substitution succeeding with exit 0).
    ...(presetOptions.model !== undefined ? { model: presetOptions.model } : {}),
    ...(presetOptions.outputStyle !== undefined ? { outputStyle: presetOptions.outputStyle } : {}),
    // `default`, not bypass. Print mode has no approver, so anything that would ask is
    // denied; `--permission-mode` (or a preset) states a wider mode where one is wanted.
    permissionMode: args.permissionMode ?? presetOptions.permissionMode ?? 'default',
    baselinePermissionAllow: productRuntime.layout.baselinePermissionAllow,
    maxTurns: args.maxTurns,
    sessionStore: args.noSessionPersistence ? undefined : sessionStore,
    disableSessionLoops: areSessionLoopsDisabled(productRuntime.environment),
    resolveDefaultLoopPrompt: createLoopDefaultPromptResolver({
      productRuntime,
      projectAccess,
      userHome: productRuntime.userHome ?? productRuntime.layout.userRoot,
    }),
    resumeSessionId: sessionResolution.resumeSessionId,
    forkSession: sessionResolution.forkSession,
    sessionName: args.sessionName,
    bare: args.bare || args.safeMode || undefined,
    // `--safe-mode`: no hook from any settings layer either.
    ...(args.safeMode ? { skipConfiguredHooks: true } : {}),
    ...presetSessionFields(presetOptions),
    ...(presetOptions.persona !== undefined ? { persona: presetOptions.persona } : {}),
    ...(presetOptions.agentName !== undefined ? { agentName: presetOptions.agentName } : {}),
    ...(presetOptions.activePresetId !== undefined
      ? { activePresetId: presetOptions.activePresetId }
      : {}),
    ...(presetOptions.enableParallelSubagents !== undefined
      ? { enableParallelSubagents: presetOptions.enableParallelSubagents }
      : {}),
    ...(presetOptions.effort !== undefined ? { effort: presetOptions.effort } : {}),
    ...(presetOptions.effortResolution !== undefined && !args.bare
      ? { effortResolution: presetOptions.effortResolution }
      : {}),
    ...(presetOptions.temperature !== undefined ? { temperature: presetOptions.temperature } : {}),
    ...(presetOptions.maxOutputTokens !== undefined
      ? { maxOutputTokens: presetOptions.maxOutputTokens }
      : {}),
    ...(presetOptions.responseFormat !== undefined
      ? { responseFormat: presetOptions.responseFormat }
      : {}),
    ...(presetOptions.language !== undefined ? { language: presetOptions.language } : {}),
    // Onto the SEED key, never onto `systemPrompt` — that one replaces the composed prompt.
    ...(presetOptions.systemPrompt !== undefined
      ? { presetSystemPrompt: presetOptions.systemPrompt }
      : {}),
    ...(presetOptions.productSections !== undefined
      ? { productSections: presetOptions.productSections }
      : {}),
    ...(presetOptions.selfVerification !== undefined
      ? { selfVerification: presetOptions.selfVerification }
      : {}),
    ...(args.systemPrompt ? { systemPrompt: args.systemPrompt } : {}),
    backgroundTaskRunners,
    subagentRunnerFactory,
    ...(agentDefinitions.length > 0 ? { agentDefinitions } : {}),
    ...(agentDefinitionRoots !== undefined ? { agentDefinitionRoots } : {}),
    ...(pluginDirectories !== undefined ? { pluginDirectories } : {}),
    ...(toolOptions.additionalTools !== undefined
      ? { additionalTools: toolOptions.additionalTools }
      : {}),
    ...(toolOptions.defaultTools !== undefined ? { defaultTools: toolOptions.defaultTools } : {}),
    ...(toolOptions.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: toolOptions.toolExecutionPolicy }
      : {}),
    ...(toolOptions.sandboxClient !== undefined
      ? { sandboxClient: toolOptions.sandboxClient }
      : {}),
    commandModules,
    commandHostAdapters,
    // Surface-resolved memory fields (empty ⇒ memory OFF, today's behavior).
    ...memorySessionOptions,
    ...(editCheckpointStore !== undefined ? { editCheckpointStore } : {}),
  });

  // A throw from run/runGoal must NOT bypass the exit-code contract — surface a non-zero exit
  // instead of leaving the process to an unhandled rejection. `process.exit(getExitCode())` stays OUTSIDE the
  // try so a NORMAL exit (including code 0) is not caught by the error branch.
  try {
    if (goalObjective) {
      await channel.runGoal(
        goalObjective,
        args.goalMaxIterations ? { maxIterations: args.goalMaxIterations } : {},
      );
    } else {
      await channel.run(prompt);
    }
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    await beforeExit?.();
    await exitAfterFlush(1);
  }
  await beforeExit?.();
  await exitAfterFlush(channel.getExitCode());
}

/**
 * Exit once everything written to stdout and stderr has been handed to the OS. On macOS a piped
 * stdout is asynchronous in Node, so `process.exit` right after the result is written drops its
 * tail (a JSON result over the pipe buffer arrives cut). An empty write's callback runs after every
 * write queued before it; a stream with nothing queued exits at once.
 */
export async function exitAfterFlush(
  code: number,
  streams: readonly NodeJS.WritableStream[] = [process.stdout, process.stderr],
): Promise<never> {
  await Promise.all(
    streams.map(
      (stream) =>
        new Promise<void>((resolve) => {
          if ((stream as NodeJS.WriteStream).writableLength === 0) return resolve();
          // A reader that closed early (EPIPE) must not turn the run's exit code into a crash.
          stream.once('error', () => resolve());
          stream.write('', () => resolve());
        }),
    ),
  );
  process.exit(code);
}
