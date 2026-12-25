/**
 * SessionSkillRouter — manages command execution and skill routing
 * for an InteractiveSession. Handles SystemCommandExecutor, SkillCommandSource,
 * and all command/skill invocation logic.
 */

import { createSlotScope } from './slot-async-scope.js';
import { toCommandListEntry, toSkillListEntry } from './interactive-session-command-projections.js';
import {
  executeSkill,
  findUnknownModuleNames,
  selectCommandModules,
  SkillCommandSource,
  SystemCommandExecutor,
} from '../commands/index.js';
import { mergeSkillCommands } from '../commands/skill-source.js';
import { createSkillActivationEvent } from '../commands/skill-activation-events.js';

import type { TSubmitFn } from './interactive-session-execution-contracts.js';
import type { ICommandHostContext } from '../command-api/index.js';
import type { IAsyncScope, IFrameworkHost } from '../host/framework-host.js';
import type {
  ICommand,
  ICommandHostAdapters,
  ICommandListEntry,
  ICommandModule,
  ICommandResult,
  ICommandSkillListEntry,
  ISkillExecutionResult,
  IForkExecutionOptions,
  ICommandSkillActivationRequest,
  IUnknownCommandModuleName,
  TCommandInvocationSource,
  TCommandSurfaceLocality,
  ISystemCommand,
  IRemoteCommandPolicy,
} from '../commands/index.js';
import type { ISkillActivationEvent } from '../commands/skill-activation-events.js';
import type { IContributionSource } from '../contributions/index.js';
import type { ISkillRootDescriptor } from '../commands/skill-source.js';
import type { TShellExecFn } from '../utils/skill-prompt.js';
import type { TDriverId } from '@robota-sdk/agent-interface/session';
import type { ISkillContentActivation, ISkillResource } from '@robota-sdk/agent-interface/command';

interface ISkillResourceWindow {
  readonly bindings: Map<string, ISkillContentActivation>;
  readonly activations: Set<ISkillContentActivation>;
  readonly signal?: AbortSignal;
  closed: boolean;
}

/** What the in-flight command's own call chain reads: who ran it, from where, and its cancellation. */
interface ICommandScope {
  readonly source: TCommandInvocationSource;
  readonly originDriverId: TDriverId | undefined;
  readonly locality: TCommandSurfaceLocality | undefined;
  /** The caller's cancellation: it reaches the turn a skill starts and the work before it. */
  readonly signal?: AbortSignal;
}

/**
 * What a user or remote command is told when it arrives while another command runs on a host that
 * cannot tell the two apart (see `SessionSkillRouter`'s constructor).
 */
const COMMAND_ALREADY_RUNNING: ICommandResult = {
  success: false,
  message: 'Another command is already running on this host. Wait for it to finish.',
};

/**
 * What a forked skill is told on a host with no `createAsyncScope`. A fork's resource window must
 * follow the fork's own calls, which only an async scope can do; without one, sibling and background
 * reads would be answered from whichever fork started last. Said once, before any fork starts.
 */
const FORK_NEEDS_ASYNC_SCOPE =
  'Forked skills need `createAsyncScope` from the host, and this host supplies none. Use a skill ' +
  'that does not set `context: fork`, or a host that lends `createAsyncScope`.';

function normalizeNameToken(name: string): string {
  return name.trim().replace(/^\/+/, '').split(/\s+/)[0] ?? '';
}

function getQualifiedSkillName(rawInput?: string): string | undefined {
  if (!rawInput?.startsWith('/')) return undefined;
  const firstToken = rawInput.slice(1).trim().split(/\s+/)[0];
  return firstToken && firstToken.length > 0 ? firstToken : undefined;
}

export class SessionSkillRouter {
  /** Absent when the host has no `createAsyncScope`: no fork can run, so no fork window exists. */
  private readonly forkResourceWindow: IAsyncScope<ISkillResourceWindow> | undefined;
  /**
   * The in-flight command's source and its origin driver id
   * (server-assigned). Scoped to that command's own async chain, not shared fields: two commands in
   * flight at once each see their own, and neither can overwrite or strand the other's.
   */
  private readonly commandScope: IAsyncScope<ICommandScope>;
  /**
   * Set when the host tracks no async context. The command scope is then a single slot, correct only
   * for work nested in the command that set it, so commands are admitted by `admitCommand` instead of
   * being told apart by their call chain.
   */
  private readonly singleFlight: boolean;
  /** User and remote commands running now; with a single-flight host this is 0 or 1. */
  private userCommandsInFlight = 0;
  private modelCommandsInFlight = 0;
  /** User or remote commands that have handed over to the turn they started, and are waiting on it. */
  private commandTurnsStarted = 0;
  private skillWindow?: {
    readonly turnId: string | symbol;
    readonly stop: AbortController;
    readonly signal: AbortSignal;
    readonly activations: Set<ISkillContentActivation>;
    readonly bindings: Map<string, ISkillContentActivation>;
    closed: boolean;
  };

  beginTurnSkillActivation(turnId: string | symbol, signal?: AbortSignal): void {
    if (this.skillWindow) throw new Error('A skill activation turn is already active.');
    const stop = new AbortController();
    const effective = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    this.skillWindow = {
      turnId,
      stop,
      signal: effective,
      activations: new Set(),
      bindings: new Map(),
      closed: false,
    };
  }

  endTurnSkillActivation(turnId: string | symbol): readonly Error[] {
    const window = this.skillWindow;
    if (!window || window.turnId !== turnId) return [];
    window.closed = true;
    this.skillWindow = undefined;
    window.stop.abort();
    const errors: Error[] = [];
    for (const activation of window.activations) {
      try {
        activation.close();
      } catch (error) {
        errors.push(error instanceof Error ? error : new Error(String(error)));
      }
    }
    window.activations.clear();
    window.bindings.clear();
    return errors;
  }

  abortSkillActivations(): readonly Error[] {
    return this.skillWindow ? this.endTurnSkillActivation(this.skillWindow.turnId) : [];
  }

  async validateTurnSkillActivations(turnId: string): Promise<void> {
    const window = this.skillWindow;
    if (!window || window.turnId !== turnId) throw new Error('Skill activation turn has ended.');
    for (const activation of window.activations) {
      await activation.validate();
      window.signal.throwIfAborted();
      if (this.skillWindow !== window) throw new Error('Skill activation turn has ended.');
    }
  }
  readonly commandExecutor: SystemCommandExecutor;
  /** Command modules received at construction — retained for live re-selection. */
  private readonly allCommandModules: readonly ICommandModule[];
  private readonly skillCommandSource: SkillCommandSource;
  private readonly commandHostAdapters?: ICommandHostAdapters;
  /**
   * `createAsyncScope` is the host's `createAsyncScope`, which lets each command's scope and each
   * fork's resource window follow its own call chain. A host without one (a browser) cannot tell
   * overlapping chains apart, so the router stays strictly nested instead:
   * - one user or remote command runs at a time, and a second is refused;
   * - a model command runs only when no user or remote command does, or when that command has started
   *   its own turn (the model commands of one turn all carry the same scope, so they cannot overwrite
   *   each other); any other is refused, since a slot read after an await would hand the user command
   *   the model's source and locality;
   * - a forked skill is refused before it starts, since its resource window needs a scope.
   */
  constructor(
    commandModules: readonly ICommandModule[],
    contributionSources: readonly IContributionSource[],
    skillRoots: readonly ISkillRootDescriptor[],
    commandHostAdapters: ICommandHostAdapters | undefined,
    private readonly getSession: () => ICommandHostContext,
    private readonly getSessionId: () => string,
    private readonly onSubmit: TSubmitFn,
    private readonly onApplyResult: (result: string) => Promise<void>,
    private readonly recordSkillActivation: (
      event: ISkillActivationEvent,
      appendHistory: boolean,
    ) => void,
    private readonly runSkillInFork: (
      content: string,
      options: IForkExecutionOptions,
    ) => Promise<string>,
    /** Called when a fork-context skill needs full lifecycle management (executing flag etc.) */
    private readonly onForkSkill: (
      skill: ICommand,
      args: string,
      displayInput: string | undefined,
      qualifiedName: string | undefined,
      invocation: ISkillActivationEvent['invocation'],
      signal: AbortSignal | undefined,
    ) => Promise<ISkillExecutionResult>,
    /** Called for blocking commands — wraps execution with thinking/executing lifecycle */
    private readonly onBlockingCommand: (
      execute: () => Promise<ICommandResult>,
    ) => Promise<ICommandResult>,
    createAsyncScope: IFrameworkHost['createAsyncScope'],
    private readonly shellExec?: TShellExecFn,
    /** Optional remote-command policy. Undefined → allow (local == remote); provide one only to opt into a restriction. */
    private readonly remoteCommandPolicy?: IRemoteCommandPolicy,
    /** Skills from the bundle plugins the session loaded. */
    private pluginSkills: readonly ICommand[] = [],
    /** Defer host-supplied instructions until their submitted turn owns execution. */
    private readonly onSubmitPreparedSkill?: (
      preparePrompt: () => Promise<string>,
      displayInput: string | undefined,
      rawInput: string | undefined,
      originDriverId: TDriverId | undefined,
      signal: AbortSignal | undefined,
    ) => Promise<void>,
  ) {
    this.singleFlight = createAsyncScope === undefined;
    this.forkResourceWindow = createAsyncScope?.<ISkillResourceWindow>();
    this.commandScope = createAsyncScope?.<ICommandScope>() ?? createSlotScope<ICommandScope>();
    this.allCommandModules = commandModules;
    this.commandExecutor = new SystemCommandExecutor(
      commandModules.flatMap((module) => module.systemCommands ?? []),
    );
    this.skillCommandSource = new SkillCommandSource(contributionSources, skillRoots);
    this.commandHostAdapters = commandHostAdapters;
  }
  /**
   * Re-filter the session's command modules and rebuild the executor live. It also
   * returns unmatched `enabled`/`disabled` names so `/preset` can report them instead of dropping them.
   */
  reapplyCommandModuleSelection(
    enabled: readonly string[] | undefined,
    disabled: readonly string[] | undefined,
  ): readonly IUnknownCommandModuleName[] {
    const selected = selectCommandModules(this.allCommandModules, enabled, disabled);
    this.commandExecutor.replaceCommands(selected.flatMap((module) => module.systemCommands ?? []));
    return findUnknownModuleNames(
      this.allCommandModules.map((module) => module.name),
      enabled,
      disabled,
    );
  }

  async shutdownModules(): Promise<unknown[]> {
    const activationErrors = this.abortSkillActivations();
    const host = this.getSession();
    const results = await Promise.allSettled(
      this.allCommandModules.map((module) => Promise.resolve().then(() => module.shutdown?.(host))),
    );
    return [
      ...activationErrors,
      ...results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : [])),
    ];
  }

  getCommandInvocationSource(): TCommandInvocationSource {
    return this.commandScope.getStore()?.source ?? 'user';
  }

  canRunDuringTurn(name: string, args: string, source: TCommandInvocationSource): boolean {
    if (source !== 'user' && source !== 'remote') return false;
    const command = this.commandExecutor.getCommand(normalizeNameToken(name));
    return command?.lifecycle === 'inline' && command.canRunDuringTurn?.(args.trim()) === true;
  }

  /** Allow-by-default, matching every other transport-origin default here. */
  getCommandSurfaceLocality(): TCommandSurfaceLocality {
    return this.commandScope.getStore()?.locality ?? 'local';
  }

  getCommandSurfaceLocalityEvidence(): TCommandSurfaceLocality | undefined {
    return this.commandScope.getStore()?.locality;
  }

  getCommandOriginDriverId(): TDriverId | undefined {
    return this.commandScope.getStore()?.originDriverId;
  }

  /** The running command's cancellation, if its caller gave one. */
  getCommandSignal(): AbortSignal | undefined {
    return this.commandScope.getStore()?.signal;
  }

  getCommandHostAdapters(): ICommandHostAdapters {
    return this.commandHostAdapters ?? {};
  }

  listCommands(): ICommandListEntry[] {
    return this.commandExecutor.listCommands().map(toCommandListEntry);
  }

  replacePluginSkills(skills: readonly ICommand[]): void {
    this.pluginSkills = skills;
  }

  listSkills(): ICommandSkillListEntry[] {
    return this.allSkills().map(toSkillListEntry);
  }

  async readSkillResource(name: string, uri: string): Promise<ISkillResource> {
    const fork = this.forkResourceWindow?.getStore();
    const window = fork ?? this.skillWindow;
    const check = () => {
      if (!window || window.closed || (!fork && this.skillWindow !== window))
        throw new Error('No active skill resource window.');
      window.signal?.throwIfAborted();
    };
    check();
    const activation = window?.bindings.get(normalizeNameToken(name).toLowerCase());
    if (!activation?.resources)
      throw new Error(`No active supporting resources for skill: ${name}`);
    if (!activation.resources.manifest.some((resource) => resource.uri === uri))
      throw new Error('Resource is outside the active skill manifest.');
    const resource = await activation.resources.read(uri, window?.signal);
    check();
    return resource;
  }

  /** The session's own skills, then the plugin skills whose names they do not already use. */
  private allSkills(): ICommand[] {
    return mergeSkillCommands(
      mergeSkillCommands(this.skillCommandSource.getCommands(), this.pluginSkills),
      this.commandHostAdapters?.skillCommands?.getCommands() ?? [],
    );
  }

  listModelInvocableCommands(): Array<{ name: string; description: string }> {
    return this.commandExecutor.listModelInvocableCommands().map((cmd) => ({
      name: cmd.name,
      description: cmd.description,
    }));
  }

  findSkillCommand(name: string): ICommand | undefined {
    const normalizedName = normalizeNameToken(name);
    return this.allSkills().find(
      (skill) => skill.name.toLowerCase() === normalizedName.toLowerCase(),
    );
  }

  async executeCommand(
    name: string,
    args: string,
    source: TCommandInvocationSource = 'user',
    originDriverId?: TDriverId,
    locality?: TCommandSurfaceLocality,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ICommandResult | null> {
    const normalizedName = normalizeNameToken(name);
    const command = this.commandExecutor.getCommand(normalizedName);
    const commandArgs = args.trim();
    if (!command) {
      const skill = this.findSkillCommand(normalizedName);
      const skillsCommand = this.commandExecutor.getCommand(
        this.commandExecutor.getSemanticRoles().skillActivation ?? '',
      );
      if (!skill || !skillsCommand) return null;
      return this.executeCommandWithSource(
        source,
        skillsCommand,
        commandArgs.length > 0 ? `${skill.name} ${commandArgs}` : skill.name,
        originDriverId,
        locality,
        options?.signal,
      );
    }
    return this.executeCommandWithSource(
      source,
      command,
      commandArgs,
      originDriverId,
      locality,
      options?.signal,
    );
  }

  async executeCommandWithSource(
    source: TCommandInvocationSource,
    command: ISystemCommand,
    args: string,
    originDriverId?: TDriverId,
    locality?: TCommandSurfaceLocality,
    signal?: AbortSignal,
  ): Promise<ICommandResult> {
    const leave = this.admitCommand(source);
    if (leave === undefined) return { ...COMMAND_ALREADY_RUNNING };
    try {
      return await this.runCommandInScope(source, command, args, originDriverId, locality, signal);
    } finally {
      leave();
    }
  }

  /**
   * Whether a command from `source` may start now, and how it says it is done; `undefined` refuses it.
   *
   * With a host async scope every command is admitted: its scope follows its own call chain. Without
   * one the scope is a single slot that a command reads after an await, so nothing may be admitted
   * that could sit on top of a command still reading it:
   * - a user or remote command starts only when nothing else runs;
   * - a model command starts when no user or remote command runs, or when that command has started
   *   its own turn and waits on it, which is when its model commands are the ones running. Model
   *   commands of one turn carry the same scope, down to the cancellation, which is the turn's, so any
   *   number of them may overlap.
   */
  private admitCommand(source: TCommandInvocationSource): (() => void) | undefined {
    if (!this.singleFlight) return () => undefined;
    const model = source === 'model';
    if (model) {
      if (this.userCommandsInFlight > 0 && this.commandTurnsStarted === 0) return undefined;
      this.modelCommandsInFlight += 1;
    } else {
      if (this.userCommandsInFlight > 0 || this.modelCommandsInFlight > 0) return undefined;
      this.userCommandsInFlight += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (model) this.modelCommandsInFlight -= 1;
      else this.userCommandsInFlight -= 1;
    };
  }

  /**
   * Runs the start of the turn a user or remote command submits, so that on a single-flight host the
   * model commands of that turn are known to belong to the command waiting on it. Anything else the
   * router runs for a command is not a turn.
   */
  private async startingOwnTurn<T>(start: () => Promise<T>): Promise<T> {
    const running = this.commandScope.getStore();
    if (!this.singleFlight || running === undefined || running.source === 'model') return start();
    this.commandTurnsStarted += 1;
    try {
      return await start();
    } finally {
      this.commandTurnsStarted -= 1;
    }
  }

  /** A forked skill cannot run where there is no scope to keep its resource window to its own calls. */
  private refuseForkWithoutScope(skill: ICommand): void {
    if (skill.context === 'fork' && this.forkResourceWindow === undefined) {
      throw new Error(FORK_NEEDS_ASYNC_SCOPE);
    }
  }

  private async runCommandInScope(
    source: TCommandInvocationSource,
    command: ISystemCommand,
    args: string,
    originDriverId: TDriverId | undefined,
    locality: TCommandSurfaceLocality | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ICommandResult> {
    const scope = { source, originDriverId, locality, ...(signal !== undefined ? { signal } : {}) };
    return this.commandScope.run(scope, async () => {
      // Local == remote — a transport-origin command runs exactly as a locally-typed one (pairing is
      // the trust boundary; the universal permission system governs anything dangerous). This is **allow-by-
      // default**: with no injected policy it always allows; an OPTIONAL `remoteCommandPolicy` may restrict for a
      // consumer that opts in. (The guard is kept only as that opt-in seam.)
      if (source === 'remote' && this.remoteCommandPolicy) {
        const readOnly = !this.commandExecutor.resolveRequiresPermission(command);
        if (!this.remoteCommandPolicy.isAllowed(command.name, readOnly)) {
          return {
            success: false,
            message: `command '${command.name}' is not permitted by the configured remote-command policy`,
          };
        }
      }
      if (command.lifecycle === 'blocking') {
        return this.onBlockingCommand(() => this.executeForegroundCommand(command, args));
      }
      return await this.commandExecutor.executeCommand(command, this.getSession(), args);
    });
  }

  async executeModelCommand(
    name: string,
    args: string,
    signal?: AbortSignal,
  ): Promise<ICommandResult | null> {
    const leave = this.admitCommand('model');
    if (leave === undefined) return { ...COMMAND_ALREADY_RUNNING };
    try {
      return await this.commandScope.run(
        {
          source: 'model',
          originDriverId: undefined,
          locality: undefined,
          ...(signal !== undefined ? { signal } : {}),
        },
        () => this.commandExecutor.executeModelInvocable(name, this.getSession(), args),
      );
    } finally {
      leave();
    }
  }

  async executeSkillCommandByName(
    name: string,
    args: string,
    request: ICommandSkillActivationRequest,
  ): Promise<ICommandResult | null> {
    // Read before the first await: the turn this skill submits belongs to the command that ran it,
    // and cancelling that command cancels it.
    const originDriverId = this.getCommandOriginDriverId();
    const signal = this.getCommandSignal();
    const skill = this.findSkillCommand(name);
    if (!skill) return null;

    if (request.invocationSource === 'model') {
      if (skill.disableModelInvocation === true) {
        return { success: false, message: `Skill is not model-invocable: ${skill.name}` };
      }
      const result = await this.executeSkillWithActivation(skill, args, 'model-tool');
      return {
        success: true,
        message: `Skill activated: ${skill.name}`,
        data: {
          skill: skill.name,
          mode: result.mode,
          ...(result.prompt !== undefined ? { prompt: result.prompt } : {}),
          ...(result.result !== undefined ? { result: result.result } : {}),
        },
      };
    }

    await this.executeUserResolvedSkillCommand(
      skill,
      args,
      request.displayInput,
      request.rawInput,
      'user-slash',
      originDriverId,
      signal,
    );
    // `data.sessionExecution` — the requester-local "session turn started" hint.
    return {
      success: true,
      message: '',
      data: { skill: skill.name, sessionExecution: true },
    };
  }

  async executeUserResolvedSkillCommand(
    skill: ICommand,
    args: string,
    displayInput: string | undefined,
    rawInput: string | undefined,
    invocation: ISkillActivationEvent['invocation'],
    /** Who ran the command; its submitted turn is theirs. Absent means the owner. */
    originDriverId?: TDriverId,
    /** Cancels the skill's preparation and the turn it starts; absent, only `abort()` does. */
    signal?: AbortSignal,
  ): Promise<ISkillExecutionResult> {
    if (skill.userInvocable === false) {
      throw new Error(`Skill is not user-invocable: ${skill.name}`);
    }
    const qualifiedName = getQualifiedSkillName(rawInput);

    if (skill.context === 'fork') {
      this.refuseForkWithoutScope(skill);
      return this.onForkSkill(skill, args, displayInput, qualifiedName, invocation, signal);
    }

    if (skill.skillContentLoader) {
      const submitPrepared = this.onSubmitPreparedSkill;
      if (!submitPrepared) throw new Error('Lazy user skills require turn preparation.');
      await this.startingOwnTurn(() =>
        submitPrepared(
          async () => {
            const result = await this.executeSkillWithActivation(
              skill,
              args,
              invocation,
              qualifiedName,
            );
            if (result.mode !== 'inject' || !result.prompt)
              throw new Error('Lazy user skill did not produce instructions for its turn.');
            return result.prompt;
          },
          displayInput,
          rawInput,
          originDriverId,
          signal,
        ),
      );
      // A cancelled command settles as cancelled, whichever step the cancel reached.
      signal?.throwIfAborted();
      return { mode: 'inject' };
    }

    const result = await this.executeSkillWithActivation(
      skill,
      args,
      invocation,
      qualifiedName,
      signal,
    );
    if (result.mode === 'inject') {
      // The turn belongs to whoever issued the command: a remote co-driver's skill is its turn, attributed
      // exactly as its direct prompts are, never the owner's. Its cancellation is the command's.
      const prompt = result.prompt;
      if (prompt) {
        const options = {
          ...(originDriverId !== undefined ? { driverId: originDriverId } : {}),
          ...(signal !== undefined ? { signal } : {}),
        };
        await this.startingOwnTurn(() =>
          this.onSubmit(
            prompt,
            displayInput,
            rawInput,
            Object.keys(options).length > 0 ? options : undefined,
          ),
        );
      }
      signal?.throwIfAborted();
      return result;
    }
    await this.onApplyResult(result.result ?? '(empty response)');
    return result;
  }

  async executeSkillWithActivation(
    skill: ICommand,
    args: string,
    invocation: ISkillActivationEvent['invocation'],
    qualifiedName?: string,
    /** The caller's cancellation, joined with the owning turn's when there is one. */
    signal?: AbortSignal,
  ): Promise<ISkillExecutionResult> {
    // Before the activation event and before the skill's content is acquired: a refused fork starts nothing.
    this.refuseForkWithoutScope(skill);
    const window = this.skillWindow;
    const fork = this.forkResourceWindow?.getStore();
    const owner = fork ?? window;
    if (fork?.closed) throw new Error('Skill activation fork has ended.');
    const effectiveSignal =
      owner?.signal !== undefined && signal !== undefined
        ? AbortSignal.any([owner.signal, signal])
        : (owner?.signal ?? signal);
    this.emitSkillActivation(skill, invocation, 'started', qualifiedName);
    try {
      const result = await executeSkill(
        skill,
        args,
        {
          ...(effectiveSignal ? { signal: effectiveSignal } : {}),
          retainActivation: (activation) => {
            if (!owner || owner.closed || (!fork && this.skillWindow !== window))
              throw new Error('Lazy skill injection requires its owning turn.');
            owner.signal?.throwIfAborted();
            owner.activations.add(activation);
            owner.bindings.set(skill.name.toLowerCase(), activation);
          },
          describeResources: (activation) => {
            if (!activation.resources?.manifest.length) return '';
            const command = this.commandExecutor.getSemanticRoles().skillResourceRead;
            if (!command || !this.commandExecutor.isModelInvocable(command))
              return 'Supporting-file access is unavailable on this command surface.';
            return `Supporting resources remain verified data within this execution; reading a nested SKILL.md does not activate it. Invoke the projected command with id ${JSON.stringify(command)} and args as a JSON array [${JSON.stringify(skill.name)}, "<resource-uri>"]. Available resources: ${JSON.stringify(activation.resources.manifest)}.`;
          },
          runInFork: async (content, options, activation) => {
            const windows = this.forkResourceWindow;
            if (windows === undefined) throw new Error(FORK_NEEDS_ASYNC_SCOPE);
            const scope: ISkillResourceWindow = {
              bindings: new Map(activation ? [[skill.name.toLowerCase(), activation]] : []),
              activations: new Set(),
              ...(options.signal ? { signal: options.signal } : {}),
              closed: false,
            };
            let result = '';
            const errors: unknown[] = [];
            try {
              result = await windows.run(scope, () => this.runSkillInFork(content, options));
            } catch (error) {
              errors.push(error);
            }
            scope.closed = true;
            scope.bindings.clear();
            for (const admitted of scope.activations) {
              try {
                admitted.close();
              } catch (error) {
                errors.push(error);
              }
            }
            scope.activations.clear();
            if (errors.length === 1) throw errors[0];
            if (errors.length)
              throw new AggregateError(errors, 'Fork skill execution or cleanup failed.');
            return result;
          },
          ...(this.shellExec ? { shellExec: this.shellExec } : {}),
        },
        {
          sessionId: this.getSessionId(),
          ...(skill.skillDirectory !== undefined ? { skillDir: skill.skillDirectory } : {}),
          ...(skill.pluginDir !== undefined ? { pluginRoot: skill.pluginDir } : {}),
        },
      );
      this.emitSkillActivation(skill, invocation, 'completed', qualifiedName, {
        appendHistory: false,
      });
      return result;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.emitSkillActivation(skill, invocation, 'failed', qualifiedName, {
        error: error.message,
      });
      throw error;
    }
  }

  private emitSkillActivation(
    skill: ICommand,
    invocation: ISkillActivationEvent['invocation'],
    status: ISkillActivationEvent['status'],
    qualifiedName?: string,
    options: { appendHistory?: boolean; error?: string } = {},
  ): void {
    const event = createSkillActivationEvent({
      skill,
      invocation,
      status,
      ...(qualifiedName !== undefined ? { qualifiedName } : {}),
      ...(options.error !== undefined ? { error: options.error } : {}),
    });
    this.recordSkillActivation(event, options.appendHistory ?? status !== 'completed');
  }

  private async executeForegroundCommand(
    command: ISystemCommand,
    args: string,
  ): Promise<ICommandResult> {
    try {
      return await this.commandExecutor.executeCommand(command, this.getSession(), args);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return { success: false, message: `Error: ${errMsg}` };
    }
  }
}
