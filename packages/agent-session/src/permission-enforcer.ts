/**
 * PermissionEnforcer — handles tool permission checking, hook execution,
 * and tool output truncation.
 *
 * Extracted from Session to separate permission/hook concerns from
 * conversation management.
 */

import {
  allowRulesForAutoMode,
  applyPresetToolLists,
  evaluatePermission,
  findInvalidPermissionPatterns,
  findPermissionPatternWarnings,
  getToolPermissionProfile,
  isToolDeniedOutright,
  matchesAnyPattern,
  projectPermissionPolicy,
  registerToolPermissionProfile,
  requiresFreshApproval,
  runHooks,
} from '@robota-sdk/agent-core';

import { decideApproval } from './abortable-approval.js';
import { checkpointedApproval, hasCheckpointedApproval } from './checkpointed-approval.js';
import { AutoModeGate } from './auto-mode-gate.js';
import { consentScopeFor } from './consent-scope.js';
import { buildHookInput, runPreToolGate } from './tool-hook-helpers.js';
import { PermissionDenialLog } from './permission-denial-log.js';
import { wrapToolWithPermission } from './tool-permission-wrapper.js';
import { requireHookTypeExecutors } from './require-hook-type-executors.js';

import type {
  IPermissionEnforcerOptions,
  IPermissionRefusal,
  TPermissionHandler,
  TPermissionResult,
  ITerminalOutput,
  ISpinner,
} from './permission-types.js';
import type { TTrackBackgroundHook } from './background-hooks.js';
import type { IPermissionDenial } from './permission-denial-log.js';
import type { ISessionLogger, TSessionLogData } from './session-logger.js';
import type { TPreToolHookDecision } from './tool-hook-helpers.js';
import type { IToolWrapperDeps } from './tool-permission-wrapper.js';
import type {
  IHookTypeExecutor,
  IToolExecutionContext,
  IToolWithEventService,
  TToolArgs,
  TToolParameters,
  THooksConfig,
  TResolveInWorkspace,
} from '@robota-sdk/agent-core';

export type { TPermissionHandler, TPermissionResult, ITerminalOutput, ISpinner };
export type { IPermissionEnforcerOptions };

type TApprovalOutcome = Awaited<ReturnType<typeof decideApproval>>;

/**
 * Throw naming every malformed permission pattern and why. Allow rules are held to
 * the narrower allow grammar.
 */
function assertPermissionPatternsEvaluable(rules: {
  allow: readonly string[];
  restrictive: readonly string[];
}): void {
  const problems = [
    ...findInvalidPermissionPatterns(rules.allow, 'allow'),
    ...findInvalidPermissionPatterns(rules.restrictive, 'deny'),
  ];
  if (problems.length === 0) return;
  const listed = problems.map(({ pattern, reason }) => `"${pattern}" ${reason}`).join('; ');
  throw new Error(
    `Invalid permission pattern(s) in permissions.allow/deny/ask: ${listed}. ` +
      'Fix the pattern where it is configured.',
  );
}

/** How a decision's call will run, where that changes the answer. */
interface IDecisionScope {
  readonly continuation?: IToolExecutionContext['continuation'];
  /** `false` when the call will NOT run inside the command sandbox, so its approval cannot apply. */
  readonly sandboxed?: boolean;
  /** What the call's PreToolUse hooks decided, applied after the rules and mode. */
  readonly hookDecision?: TPreToolHookDecision;
  /** The tool call's id, so a prompt raised for it can name the call its `tool_start` will report. */
  readonly executionId?: string;
}

export class PermissionEnforcer {
  private readonly sessionId: string;
  private readonly cwd: string;
  private readonly getPermissionMode: IPermissionEnforcerOptions['getPermissionMode'];
  private readonly config: IPermissionEnforcerOptions['config'];
  private readonly terminal: ITerminalOutput;
  private readonly permissionHandler?: TPermissionHandler;
  private readonly promptForApprovalFn?: IPermissionEnforcerOptions['promptForApprovalFn'];
  private readonly sessionLogger?: ISessionLogger;
  private readonly onToolExecution?: IPermissionEnforcerOptions['onToolExecution'];
  private readonly hookTypeExecutors: readonly IHookTypeExecutor[];
  private readonly trackBackground?: TTrackBackgroundHook;
  private readonly transcriptPath?: string;
  /**
   * Consent is remembered as PATTERNS (`consentScopeFor`), not tool names, and read
   * back through the gate's own matcher — approving one argument does not allow every argument.
   */
  private readonly sessionAllowedTools = new Set<string>();
  /** The configured rules before any preset contributed — see {@link applyPresetToolLists}. */
  private readonly presetFreeRules: { allow: readonly string[]; deny: readonly string[] };
  private readonly onProjectAllowTool?: (toolName: string) => void;
  private readonly permissionPolicy?: IPermissionEnforcerOptions['permissionPolicy'];
  private readonly taskPermissions?: IPermissionEnforcerOptions['taskPermissions'];
  private readonly pathProtection: IPermissionEnforcerOptions['pathProtection'];
  private readonly homeDirectory: string | undefined;
  private readonly resolveInWorkspace: TResolveInWorkspace | undefined;
  private readonly canonicalizePath: (path: string) => string;
  private readonly commandSandbox?: IPermissionEnforcerOptions['commandSandbox'];
  private readonly denials = new PermissionDenialLog();
  /** A turn a peer's message started is in progress: the one place the reply to that peer exists. */
  private peerTurn = false;
  private checkpointedApprovals = false;
  /** A managed turn cannot resume after parking, so its approvals are asked now and saved. */
  private answerInPlace = false;
  private readonly autoMode?: AutoModeGate;

  constructor(options: IPermissionEnforcerOptions) {
    this.sessionId = options.sessionId;
    this.cwd = options.cwd;
    this.getPermissionMode = options.getPermissionMode;
    this.config = options.config;
    // Absent ⇒ no preset contributed, so the configured rules ARE the preset-free base. Copied, not
    // aliased: `applyPresetToolLists` writes back into `config.permissions`, and a shared array
    // would make the base track its own output.
    this.presetFreeRules = options.presetFreePermissions ?? {
      allow: [...options.config.permissions.allow],
      deny: [...options.config.permissions.deny],
    };
    // A pattern the gate could never evaluate is refused HERE, with the pattern and
    // the reason, before any turn — not discovered one unevaluable prompt at a time at the gate.
    assertPermissionPatternsEvaluable(this.configuredRules(options));
    this.terminal = options.terminal;
    this.permissionHandler = options.permissionHandler;
    this.promptForApprovalFn = options.promptForApprovalFn;
    this.sessionLogger = options.sessionLogger;
    this.onToolExecution = options.onToolExecution;
    this.hookTypeExecutors = requireHookTypeExecutors(
      options.hookTypeExecutors,
      'PermissionEnforcer',
    );
    this.trackBackground = options.trackBackground;
    this.transcriptPath = options.transcriptPath;
    this.onProjectAllowTool = options.onProjectAllowTool;
    this.permissionPolicy = options.permissionPolicy;
    this.taskPermissions = options.taskPermissions;
    this.homeDirectory = options.homeDirectory;
    this.pathProtection = options.pathProtection;
    this.resolveInWorkspace = options.resolveInWorkspace;
    this.canonicalizePath = options.canonicalizePath ?? ((path) => path);
    this.commandSandbox = options.commandSandbox;
    if (options.permissionClassifier !== undefined) {
      if (options.sideCall === undefined)
        throw new Error(
          'A permission classifier needs the session side-call port to judge through',
        );
      this.autoMode = new AutoModeGate(options.permissionClassifier, options.sideCall);
    }
  }

  /**
   * Start a turn, which a peer's message started when `peerTurn` is true. That decides only whether
   * the reply to the peer exists; every other call is decided exactly as in any turn.
   */
  beginTurn(peerTurn: boolean, checkpointedApprovals = false, answerInPlace = false): void {
    this.peerTurn = peerTurn;
    this.checkpointedApprovals = checkpointedApprovals;
    this.answerInPlace = answerInPlace;
  }

  /** End the turn; the reply to a peer is gone until the next peer turn begins. */
  endTurn(): void {
    this.peerTurn = false;
    this.checkpointedApprovals = false;
    this.answerInPlace = false;
  }

  /** Whether `auto` mode can run here: it needs a classifier to decide for it. */
  hasPermissionClassifier(): boolean {
    return this.autoMode !== undefined;
  }

  /**
   * Let the call behind a classifier denial run once, unjudged, when the model tries it again.
   * Returns the denial, or `undefined` when `index` names no classifier denial.
   */
  allowRetryOfDenial(index: number): IPermissionDenial | undefined {
    const denial = this.denials.list()[index];
    const call = this.denials.callAt(index);
    if (denial?.reason !== 'classifier' || call === undefined || this.autoMode === undefined) {
      return undefined;
    }
    this.autoMode.grantRetry(call.toolName, call.toolArgs);
    return denial;
  }

  /** Every configured pattern, split by the grammar it is held to. */
  private configuredRules(
    options: Pick<IPermissionEnforcerOptions, 'config' | 'taskPermissions'> = {
      config: this.config,
      ...(this.taskPermissions !== undefined ? { taskPermissions: this.taskPermissions } : {}),
    },
  ): { allow: string[]; restrictive: string[] } {
    return {
      allow: [...options.config.permissions.allow, ...(options.taskPermissions?.allow ?? [])],
      restrictive: [
        ...options.config.permissions.deny,
        ...(options.config.permissions.ask ?? []),
        ...(options.taskPermissions?.deny ?? []),
      ],
    };
  }

  /**
   * Whether the model is shown this tool at all. A bare-name deny (`Tool`, `Tool(*)`, a name glob)
   * removes it rather than offering it and refusing every call. Read live, so a
   * `/preset` that denies a tool hides it from the next round.
   */
  isToolVisible(toolName: string): boolean {
    // The reply exists in a peer turn alone; a peer turn is otherwise shown what any turn is.
    const profile = getToolPermissionProfile(toolName);
    if (!this.peerTurn && profile.repliesToPeer === true) return false;
    if (this.peerTurn && profile.notInPeerTurn === true) return false;
    return !isToolDeniedOutright(toolName, [
      ...this.config.permissions.deny,
      ...(this.taskPermissions?.deny ?? []),
    ]);
  }

  /**
   * Tell the gate each tool's parameter names — the schema is what makes `Tool(name:value)` a
   * parameter rule — then re-check the rules against them, before any turn runs.
   */
  private registerToolParameters(tools: readonly IToolWithEventService[]): void {
    for (const tool of tools) {
      // Read defensively: a tool without a schema has no parameters to name.
      const schema = (tool as Partial<Pick<IToolWithEventService, 'schema'>>).schema;
      if (schema === undefined) continue;
      const properties = schema.parameters?.properties ?? {};
      registerToolPermissionProfile(schema.name, { parameters: Object.keys(properties) });
    }
    const rules = this.configuredRules();
    assertPermissionPatternsEvaluable(rules);
    for (const { pattern, reason } of findPermissionPatternWarnings(rules.restrictive)) {
      this.terminal.writeLine(`  ⚠  Permission rule "${pattern}" ${reason}.`);
    }
  }

  /** Wrap all tools with permission checking */
  wrapTools(tools: IToolWithEventService[]): IToolWithEventService[] {
    this.registerToolParameters(tools);
    // Built explicitly rather than cast. A blind assertion here would compile only by silencing the
    // private-member mismatch. Naming the members is what makes the extraction a boundary: if
    // the wrapper starts reading another, this stops compiling instead of quietly widening.
    const deps: IToolWrapperDeps = {
      sessionId: this.sessionId,
      cwd: this.cwd,
      config: this.config,
      terminal: this.terminal,
      transcriptPath: this.transcriptPath,
      onToolExecution: this.onToolExecution,
      hookTypeExecutors: this.hookTypeExecutors,
      trackBackground: this.trackBackground,
      getPermissionMode: this.getPermissionMode,
      log: (event, detail) => this.log(event, detail),
      checkPermission: (
        toolName,
        toolArgs,
        signal,
        interaction,
        hookTraceEnv,
        continuation,
        hookDecision,
        executionId,
      ) =>
        this.decidePermission(toolName, toolArgs, signal, interaction, hookTraceEnv, {
          continuation,
          ...(hookDecision !== undefined ? { hookDecision } : {}),
          ...(executionId !== undefined ? { executionId } : {}),
        }),
    };

    return tools.map((tool) => wrapToolWithPermission(tool, deps));
  }

  /** The consent patterns granted this session via "Allow always" — e.g. `Bash(git *)`. */
  getSessionAllowedTools(): string[] {
    return [...this.sessionAllowedTools];
  }

  /** The calls this session refused, most recent first. */
  getRecentDenials(): readonly IPermissionDenial[] {
    return this.denials.list();
  }

  /** Clear all session-scoped allow rules. */
  clearSessionAllowedTools(): void {
    this.sessionAllowedTools.clear();
  }

  /**
   * Replace the configured permission rules on a LIVE session.
   *
   * The seam is this small because `checkPermission` reads `this.config.permissions` on every call
   * rather than snapshotting it at construction — so the next call sees the new rules and nothing
   * needs re-wiring. Without a seam the startup path could apply a preset's tool lists and the live
   * `/preset` path could not, which is the divergence `scan-preset-projection` exists to measure:
   * one session holding two answers for the same preset depending on WHEN it was chosen.
   *
   * **A call already in flight runs to completion.** `checkPermission` is awaited BEFORE the tool
   * executes, so such a call has already passed its gate, and a gate is a decision at a point in
   * time. There is also no rollback for a partially applied tool — a file already written stays
   * written — so a revocation that cannot undo is a stop, not a denial. Building one would rest on
   * the cancellation path, which is declared at several layers and not yet honoured by a running tool.
   *
   * A newly applied denial DOES outrank an earlier "always allow": `evaluatePermission` answers
   * `deny` before `promptForApproval` — the only reader of `sessionAllowedTools` — is reached. That
   * is not new behaviour here; it is the existing precedence, and it agrees with the combine rule
   * that a denial is not weakened by a later layer.
   */
  /**
   * The rules the next `checkPermission` will read.
   *
   * Exposed so a case can assert what a live re-application PRODUCED, not merely that the method
   * exists. Review found the first cut composing onto a contaminated base and no test could see it,
   * because nothing could look at the rules.
   */
  currentPermissionRules(): {
    allow: readonly string[];
    deny: readonly string[];
    ask: readonly string[];
  } {
    return {
      allow: [...this.config.permissions.allow],
      deny: [...this.config.permissions.deny],
      ask: [...(this.config.permissions.ask ?? [])],
    };
  }

  applyPresetToolLists(preset: {
    allowedTools?: readonly string[];
    deniedTools?: readonly string[];
  }): void {
    // The BASE is what the session was configured with independently of any preset — SUPPLIED, not
    // captured here. Capturing it lazily read `config.permissions` after the startup preset's
    // patterns were already baked in, so the first preset's allowlist survived every later switch:
    // the accumulation the replace rule exists to prevent, arriving through the base rather than
    // through the merge. Review found it; the comment two lines up had described the failure exactly
    // and the code still had it.
    const next = applyPresetToolLists(this.presetFreeRules, preset);
    this.config.permissions.allow = next.allow;
    this.config.permissions.deny = next.deny;
  }

  /** Evaluate permission for a tool call. `signal` cancels a pending approval; see
   * `decideApproval` for why a cancelled approval denies. */
  async checkPermission(
    toolName: string,
    toolArgs: TToolArgs,
    signal?: AbortSignal,
    interaction: IToolExecutionContext['permissionInteraction'] = 'interactive',
    hookTraceEnv?: IToolExecutionContext['hookTraceEnv'],
  ): Promise<boolean> {
    return (
      (await this.decidePermission(toolName, toolArgs, signal, interaction, hookTraceEnv)) === true
    );
  }

  /**
   * Decide an action that has `toolName`'s effect but does not run through that tool — a command
   * that starts a process, say. It passes what the tool call would: the PreToolUse hooks (so
   * guardrails apply), then the gate's rules, mode, remembered consent and prompt. It never takes
   * the command sandbox's auto-approval, because the action does not run inside that sandbox.
   */
  async checkDelegatedToolCall(
    toolName: string,
    toolParameters: TToolParameters,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const hookInput = buildHookInput(
      this.sessionId,
      this.cwd,
      toolName,
      toolParameters,
      this.getPermissionMode(),
      this.transcriptPath,
    );
    const gate = await runPreToolGate(this.config.hooks, hookInput, this.hookTypeExecutors);
    if (gate.refusal || gate.parameters !== undefined) {
      this.log('tool_blocked', { tool: toolName, reason: 'hook', delegated: true });
      return false;
    }
    const decision = await this.decidePermission(
      toolName,
      toolParameters as TToolArgs,
      signal,
      'interactive',
      undefined,
      { sandboxed: false, ...(gate.decision !== undefined ? { hookDecision: gate.decision } : {}) },
    );
    return decision === true;
  }

  /** {@link checkPermission}, keeping the reason a refusal carries for the model. */
  private async decidePermission(
    toolName: string,
    toolArgs: TToolArgs,
    signal?: AbortSignal,
    interaction: IToolExecutionContext['permissionInteraction'] = 'interactive',
    hookTraceEnv?: IToolExecutionContext['hookTraceEnv'],
    scope: IDecisionScope = {},
  ): Promise<boolean | IPermissionRefusal> {
    const verdict = await this.evaluateToolPermission(
      toolName,
      toolArgs,
      signal,
      interaction,
      hookTraceEnv,
      scope,
    );
    if (verdict !== true) return verdict;
    signal?.throwIfAborted();
    // Existing host denials still bind if current policy or remembered consent became permissive.
    return (
      (await checkpointedApproval(
        {
          sessionId: this.sessionId,
          cwd: this.cwd,
          toolName,
          toolArgs,
          canonicalizePath: this.canonicalizePath,
        },
        scope.continuation,
        false,
      )) ?? true
    );
  }

  private async evaluateToolPermission(
    toolName: string,
    toolArgs: TToolArgs,
    signal?: AbortSignal,
    interaction: IToolExecutionContext['permissionInteraction'] = 'interactive',
    hookTraceEnv?: IToolExecutionContext['hookTraceEnv'],
    scope: IDecisionScope = {},
  ): Promise<boolean | IPermissionRefusal> {
    // ONE evaluator for every caller. A background/subagent policy only
    // adds a ceiling, an ask-everything flag and the task's own lists; the ceiling is checked before
    // bypassPermissions, so a policy still binds under a permissive mode.
    const policy =
      this.permissionPolicy !== undefined
        ? projectPermissionPolicy(this.permissionPolicy, {
            taskAllow: this.taskPermissions?.allow,
            taskDeny: this.taskPermissions?.deny,
            parentAllow: this.config.permissions.allow,
          })
        : undefined;

    const mode = this.getPermissionMode();
    const allow = [...this.config.permissions.allow, ...(policy?.allow ?? [])];
    const rules = {
      // An allow rule that lets any code run would carry every call past the classifier.
      allow: mode === 'auto' ? allowRulesForAutoMode(allow) : allow,
      deny: [...this.config.permissions.deny, ...(policy?.deny ?? [])],
      ask: this.config.permissions.ask ?? [],
    };
    const where = {
      cwd: this.cwd,
      ...(this.homeDirectory !== undefined ? { homeDirectory: this.homeDirectory } : {}),
      pathProtection: this.pathProtection,
    };
    const decision = evaluatePermission(toolName, toolArgs, mode, rules, {
      ...where,
      ...(this.resolveInWorkspace !== undefined
        ? { resolveInWorkspace: this.resolveInWorkspace }
        : {}),
      sandboxAutoApproved:
        scope.sandboxed !== false && this.sandboxAutoApproves(toolName, toolArgs),
      ...(policy?.ceiling !== undefined ? { ceiling: policy.ceiling } : {}),
      askAll: policy?.askAll ?? false,
      ...(this.peerTurn ? { peerTurn: true } : {}),
    });

    // Fire PermissionDecision (INFORMATIONAL-ONLY, non-blocking) right after the
    // decision is made. Fire-and-forget — the hook cannot change the outcome that follows.
    this.firePermissionDecisionHook(toolName, toolArgs, decision, hookTraceEnv);

    if (decision === 'deny') {
      this.denials.record(toolName, toolArgs, 'policy');
      return false;
    }
    // A hook's `ask` reaches a person whatever the mode or a remembered consent would allow, since
    // the hook asks again on every call.
    if (scope.hookDecision === 'ask') {
      return (await this.promptForApproval(toolName, toolArgs, signal, interaction, true, scope))
        .allowed;
    }
    if (decision === 'auto') return true;

    // 'approve' — route to the human-approval path. An ask that must reach a person every time is
    // not answered by a remembered consent, and does not create one.
    const fresh = requiresFreshApproval(toolName, toolArgs, rules, where);
    // In auto mode the classifier stands in for the person, except where a person is required: an
    // ask rule, a critical removal or protected path, or a policy that asks about everything.
    if (mode === 'auto' && this.autoMode !== undefined && !fresh && policy?.askAll !== true) {
      return this.decideInAutoMode(
        this.autoMode,
        toolName,
        toolArgs,
        signal,
        interaction,
        hookTraceEnv,
        scope,
      );
    }
    // A hook's `allow` answers the person's prompt, not the classifier and not an ask that must
    // reach a person.
    if (scope.hookDecision === 'allow' && !fresh && policy?.askAll !== true) return true;
    return (await this.promptForApproval(toolName, toolArgs, signal, interaction, fresh, scope))
      .allowed;
  }

  private async decideInAutoMode(
    gate: AutoModeGate,
    toolName: string,
    toolArgs: TToolArgs,
    signal: AbortSignal | undefined,
    interaction: IToolExecutionContext['permissionInteraction'],
    hookTraceEnv: IToolExecutionContext['hookTraceEnv'],
    scope: IDecisionScope,
  ): Promise<boolean | IPermissionRefusal> {
    if (gate.takeRetry(toolName, toolArgs)) return true;
    // A consent given this session still answers, unless it is one no auto-mode rule could be.
    if (
      matchesAnyPattern(toolName, toolArgs, allowRulesForAutoMode([...this.sessionAllowedTools]))
    ) {
      return true;
    }
    if (gate.isPaused()) {
      const answer = await this.promptForApproval(
        toolName,
        toolArgs,
        signal,
        interaction,
        true,
        scope,
      );
      // Only a person answering now ends the pause; a saved answer replayed on resume does not.
      if (answer.allowed && answer.answeredLive) gate.resume();
      return answer.allowed;
    }
    const judgement = await gate.judge({ toolName, toolArgs, cwd: this.cwd }, signal);
    if (signal?.aborted === true) return false;
    // The user left auto mode while the classifier was deciding: decide again under the new mode.
    if (this.getPermissionMode() !== 'auto') {
      return this.decidePermission(toolName, toolArgs, signal, interaction, hookTraceEnv, scope);
    }
    if (judgement.kind === 'allow') return true;
    this.denials.record(toolName, toolArgs, 'classifier', judgement.reason);
    return { message: judgement.message };
  }

  /**
   * The human-approval path: session-scoped allow list → custom handler → injected approval fn → fail-closed
   * deny. Every `approve` decision comes here, whoever the caller, so every ask fails closed identically
   * when no approver is attached (e.g. a detached background task). `answeredLive` says whether a
   * person was asked now rather than a saved answer replayed; only such an answer is remembered as
   * consent or ends a classifier pause.
   */
  private async promptForApproval(
    toolName: string,
    toolArgs: TToolArgs,
    signal: AbortSignal | undefined,
    interaction: IToolExecutionContext['permissionInteraction'] = 'interactive',
    fresh = false,
    { continuation, executionId }: IDecisionScope = {},
  ): Promise<{ allowed: boolean; answeredLive: boolean }> {
    const alreadyAllowed =
      !fresh && matchesAnyPattern(toolName, toolArgs, [...this.sessionAllowedTools]);
    const consentScope = consentScopeFor(toolName, toolArgs);
    if ((this.checkpointedApprovals && !alreadyAllowed) || hasCheckpointedApproval(continuation)) {
      if (signal?.aborted || interaction !== 'interactive')
        return { allowed: false, answeredLive: false };
      let answerInPlace: TApprovalOutcome | undefined;
      const allowed = await checkpointedApproval(
        {
          sessionId: this.sessionId,
          cwd: this.cwd,
          toolName,
          toolArgs,
          canonicalizePath: this.canonicalizePath,
        },
        continuation,
        true,
        this.answerInPlace
          ? async () => {
              const decided = await this.askPerson(
                toolName,
                toolArgs,
                signal,
                interaction,
                alreadyAllowed,
                executionId,
              );
              // A cancelled turn saves no answer, so a cancel can never become an approval.
              signal?.throwIfAborted();
              answerInPlace = decided;
              return decided.allowed;
            }
          : undefined,
      );
      if (answerInPlace !== undefined) {
        signal?.throwIfAborted();
        this.rememberApproval(consentScope, fresh, answerInPlace);
        return { allowed: allowed === true, answeredLive: true };
      }
      if (allowed !== true) this.denials.record(toolName, toolArgs, 'user');
      return { allowed: allowed === true, answeredLive: false };
    }
    const outcome = await this.askPerson(
      toolName,
      toolArgs,
      signal,
      interaction,
      alreadyAllowed,
      executionId,
    );
    this.rememberApproval(consentScope, fresh, outcome);
    return { allowed: outcome.allowed, answeredLive: true };
  }

  /**
   * Ask the person through the handler or the injected prompt (fail-closed deny without either),
   * and record a refusal. Both live and journaled approvals use this path.
   */
  private async askPerson(
    toolName: string,
    toolArgs: TToolArgs,
    signal: AbortSignal | undefined,
    interaction: IToolExecutionContext['permissionInteraction'],
    alreadyAllowed: boolean,
    executionId: string | undefined,
  ): Promise<TApprovalOutcome> {
    const cancelledBeforeAsking = signal?.aborted === true;
    const hasApprover =
      interaction === 'interactive' &&
      (this.permissionHandler !== undefined || this.promptForApprovalFn !== undefined);
    const outcome = await decideApproval({
      toolName,
      alreadyAllowed,
      ...(interaction === 'interactive' && this.permissionHandler
        ? { handler: this.permissionHandler }
        : {}),
      ...(interaction === 'interactive' && this.promptForApprovalFn
        ? { injectedPrompt: this.promptForApprovalFn, terminal: this.terminal }
        : {}),
      toolArgs,
      ...(signal ? { signal } : {}),
      ...(executionId !== undefined ? { executionId } : {}),
    });
    // A turn cancelled before anyone was asked is not a refusal of this call.
    if (!outcome.allowed && !cancelledBeforeAsking) {
      this.denials.record(toolName, toolArgs, hasApprover ? 'user' : 'no-approver');
    }
    return outcome;
  }

  private rememberApproval(scope: string, fresh: boolean, outcome: TApprovalOutcome): void {
    // A fresh-approval answer covers this call only: remembering its wide scope would let it answer
    // the next critical removal or protected write too.
    if (fresh) return;
    if (outcome.rememberForProject) {
      if (this.onProjectAllowTool === undefined) {
        throw new Error('Project-wide permission persistence is unavailable for this session.');
      }
      this.onProjectAllowTool(scope);
    }
    if (outcome.rememberForSession) this.sessionAllowedTools.add(scope);
  }

  /**
   * Fire the PermissionDecision hook (informational-only, non-blocking) via the shared
   * `runHooks` path. Fire-and-forget — the result is never awaited or consulted, so it cannot gate the
   * permission outcome. The sole blocking gate remains PreToolUse (`runPreToolGate`).
   */
  private firePermissionDecisionHook(
    toolName: string,
    toolArgs: TToolArgs,
    decision: string,
    hookTraceEnv: IToolExecutionContext['hookTraceEnv'],
  ): void {
    const permissionMode = this.getPermissionMode();
    const hook = runHooks(
      this.config.hooks as THooksConfig | undefined,
      'PermissionDecision',
      {
        session_id: this.sessionId,
        cwd: this.cwd,
        hook_event_name: 'PermissionDecision',
        tool_name: toolName,
        tool_input: toolArgs as Record<string, string | number | boolean | object>,
        permission_decision: decision,
        ...(permissionMode !== undefined && { permission_mode: permissionMode }),
        ...(this.transcriptPath !== undefined && { transcript_path: this.transcriptPath }),
        env: {
          CLAUDE_PROJECT_DIR: this.cwd,
          CLAUDE_SESSION_ID: this.sessionId,
        },
      },
      this.hookTypeExecutors,
      hookTraceEnv,
    ).catch(() => undefined);
    this.trackBackground?.(hook);
  }

  /** Whether the OS sandbox confines this shell command and lets it run without a prompt. */
  private sandboxAutoApproves(toolName: string, toolArgs: TToolArgs): boolean {
    if (this.commandSandbox === undefined) return false;
    const argument = getToolPermissionProfile(toolName).argument;
    if (argument?.kind !== 'command') return false;
    const command = toolArgs[argument.key];
    return typeof command === 'string' && this.commandSandbox.autoApproves(toolName, command);
  }

  /** Delegate session event to the injected logger. */
  private log(event: string, data: TSessionLogData): void {
    this.sessionLogger?.log(this.sessionId, event, data);
  }
}
