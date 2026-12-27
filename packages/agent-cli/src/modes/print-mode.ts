import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type { IToolWithEventService, TProviderCredentialResolver } from '@robota-sdk/agent-core';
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
  TSessionProviderOptions,
  TSessionShutdownTimer,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import type { createProjectSessionStore } from '@robota-sdk/agent-framework/node';
import { HeadlessInteractionChannel, RUNTIME_SHUTDOWN_TIMEOUT_MS } from '@robota-sdk/agent-framework';
import { goalRunOptions } from '../goal/goal-run-options.js';
import { optionArgv } from '../utils/option-argv.js';
import { presetSessionFields } from '../startup/preset-session-fields.js';
import { describeRefusal } from '../startup/refusal-remedy.js';
import { writeErrorLine, writeErrorText, writeText } from '../terminal-output/for-person.js';
import { streamsFor, writeForProgram } from '../terminal-output/for-program.js';
import type { IGoalState } from '@robota-sdk/agent-interface/session';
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
import { PRODUCT_MODEL_ALIASES } from '../product/model-aliases.js';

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

/** Preset-resolved identity/persona the thin-shell CLI forwards into the headless session. */
/**
 * ONE declaration, shared by every surface. A hand-written copy here could declare a field the
 * other surfaces lack, or lack one they have.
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
  /** The provider and its execution, from `composeManagedRun`; handed to the channel as one value. */
  providerOptions: TSessionProviderOptions,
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
): Promise<void> {
  const goalObjective = args.goal?.trim();
  const isGoalRun = Boolean(goalObjective) || args.goalContinue === true;
  let prompt = args.positional.join(' ').trim();

  if (!isGoalRun && !prompt && !process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer);
    }
    prompt = Buffer.concat(chunks).toString('utf-8').trim();
  }

  if (!isGoalRun && !prompt) {
    writeErrorText('Print mode (-p) requires a prompt argument (or --goal <objective>).\n');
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
      writeErrorText(
        `Restart requested (${message}) — print mode cannot restart itself; run the command again.\n`,
      );
    },
  };

  const outputFormat = args.outputFormat ?? 'text';
  // The kind `print-answer` in `for-program.ts` states for whom an answer is written.
  const answersPerson = outputFormat === 'text' && process.stdout.isTTY === true;

  const permissionMode = args.permissionMode ?? presetOptions.permissionMode ?? 'default';
  const channel = new HeadlessInteractionChannel({
    host,
    cwd,
    ...(livePromptTrace ? { livePromptTrace } : {}),
    // The channel's options are flat; this spread is the only place the value comes apart.
    ...providerOptions,
    modelAliases: PRODUCT_MODEL_ALIASES,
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
    output: {
      stdout: {
        write: answersPerson ? writeText : (text) => writeForProgram('print-answer', text),
      },
      // The run reports why it failed here, in the provider's words.
      stderr: { write: writeErrorText },
    },
    outputFormat,
    // Forward the resolved model so `--model` takes effect (an invalid model then surfaces the
    // provider's error and a non-zero exit, instead of a silent substitution succeeding with exit 0).
    ...(presetOptions.model !== undefined ? { model: presetOptions.model } : {}),
    ...(presetOptions.outputStyle !== undefined ? { outputStyle: presetOptions.outputStyle } : {}),
    // `default`, not bypass. Print mode has no approver, so anything that would ask is
    // denied; `--permission-mode` (or a preset) states a wider mode where one is wanted.
    permissionMode,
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
    // The serving provider states the effort a result reports; a bare run reports none.
    ...(!args.bare ? { reportEffort: true } : {}),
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
    // Surface-resolved memory fields (empty ⇒ memory OFF).
    ...memorySessionOptions,
    ...(editCheckpointStore !== undefined ? { editCheckpointStore } : {}),
  });

  // A throw from run/runGoal must NOT bypass the exit-code contract — surface a non-zero exit
  // instead of leaving the process to an unhandled rejection. `process.exit(getExitCode())` stays OUTSIDE the
  // try so a NORMAL exit (including code 0) is not caught by the error branch.
  try {
    if (isGoalRun) {
      const interruption = new AbortController();
      const interrupt = (): void => interruption.abort();
      // The first signal ends the run with its state saved and reported; a second one just ends it.
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, interrupt);
      const options = await goalRunOptions(
        {
          productRuntime,
          cwd,
          args,
          argv: optionArgv(process.argv).slice(2),
          permissionMode,
          restricted: projectAccess?.status !== 'trusted',
          signal: interruption.signal,
        },
        args.goalContinue === true
          ? savedGoal(sessionStore, sessionResolution.resumeSessionId)
          : undefined,
      );
      await (goalObjective
        ? channel.runGoal(goalObjective, options)
        : channel.continueGoal(options));
    } else {
      await channel.run(prompt);
    }
  } catch (error) {
    const said = describeRefusal(error, productRuntime.config.identity.cliName);
    writeErrorLine(said);
    await beforeExit?.();
    await exitAfterFlush(1);
  }
  await beforeExit?.();
  await exitAfterFlush(channel.getExitCode());
}

/** The goal in the record a run resumes; what is wrong with an unreadable one the session says itself. */
function savedGoal(
  store: ReturnType<typeof createProjectSessionStore>,
  sessionId: string | undefined,
): IGoalState | undefined {
  const outcome = sessionId === undefined ? undefined : store.load(sessionId);
  return outcome?.status === 'valid' ? outcome.record.goal : undefined;
}

const systemTimer: TSessionShutdownTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

/** The limit a mode sets for its client to take what was written; a mode without one waits for it. */
export interface IFlushLimit {
  /** The timer of the limit; the system's without it. */
  readonly startTimer?: TSessionShutdownTimer;
  /** Hears that the limit passed first, before the process exits. */
  readonly onLeft: () => void;
}

/**
 * Exit once everything written to stdout and stderr has been handed to the OS. On macOS a piped
 * stdout is asynchronous in Node, so `process.exit` right after the result is written drops its
 * tail (a JSON result over the pipe buffer arrives cut). An empty write's callback runs after every
 * write queued before it; a stream with nothing queued exits at once.
 *
 * Without `limit` this waits for as long as the reader takes: a pager may rightly read a print run's
 * answer minutes later.
 */
export async function exitAfterFlush(
  code: number,
  streams: readonly NodeJS.WritableStream[] = Object.values(streamsFor('flush')),
  limit?: IFlushLimit & { readonly beforeExit?: () => void },
): Promise<never> {
  await flushed(streams, limit);
  limit?.beforeExit?.();
  process.exit(code);
}

/** Resolves once `streams` have handed on what was written to them, or `limit` has passed. */
export async function flushed(
  streams: readonly NodeJS.WritableStream[],
  limit?: IFlushLimit,
): Promise<void> {
  // One that failed takes nothing more, and on some runtimes never says so to a later write.
  const unwritten = (streams as readonly NodeJS.WriteStream[]).filter(
    ({ writableLength, errored }) => writableLength !== 0 && !errored,
  );
  const handedOn = Promise.all(
    unwritten.map(
      (stream) =>
        new Promise<void>((resolve) => {
          // A reader that closed early (EPIPE) must not turn the run's exit code into a crash.
          stream.once('error', () => resolve());
          stream.write('', () => resolve());
        }),
    ),
  );
  if (limit === undefined || unwritten.length === 0) {
    await handedOn;
    return;
  }
  const { startTimer = systemTimer } = limit;
  let cancelTimer: (() => void) | undefined;
  try {
    const late = new Promise<false>((resolve) => {
      cancelTimer = startTimer(() => resolve(false), RUNTIME_SHUTDOWN_TIMEOUT_MS);
    });
    if (!(await Promise.race([handedOn.then(() => true), late]))) limit.onLeft();
  } finally {
    cancelTimer?.();
  }
}
