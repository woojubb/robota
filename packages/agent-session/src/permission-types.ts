import type { IToolAppView, TUniversalMessagePart } from '@robota-sdk/agent-core';
import type { IPathProtectionPolicy, TResolveInWorkspace } from '@robota-sdk/agent-core';
/**
 * Permission types — interfaces and type aliases for permission enforcement.
 */

import type { IPermissionClassifier } from './auto-mode-gate.js';
import type { TTrackBackgroundHook } from './background-hooks.js';
import type { ISessionLogger } from './session-logger.js';
import type { TPermissionMode, TSideCall, TToolArgs } from '@robota-sdk/agent-core';
import type {
  IHookTypeExecutor,
  ISpinner,
  ITerminalOutput,
  IToolResult,
  TBackgroundPermissionPolicy,
} from '@robota-sdk/agent-core';
import type {
  TPermissionRequester,
  TPermissionResultValue,
} from '@robota-sdk/agent-interface/session';

export type { ISpinner, ITerminalOutput };
export type { TPermissionRequester };

/** The part of a sandbox client the permission gate consults. */
export interface ICommandSandboxApproval {
  /**
   * Whether `toolName` runs `shellCommand` inside the sandbox and the sandbox's settings let it
   * proceed without a prompt. Only a tool the sandbox actually wraps may answer yes.
   */
  autoApproves(toolName: string, shellCommand: string): boolean;
}

/**
 * Permission handler result (the union is OWNED by `agent-interface/session` as
 * `TPermissionResultValue`; this name is the session-layer alias, not a second declaration):
 * - true: allow this invocation
 * - false: deny this invocation
 * - 'allow-session': allow this invocation and auto-approve the CONSENT SCOPE — the pattern
 *   `consentScopeFor` projects from this invocation's argument, e.g. `Bash(git *)` —
 *   for the rest of the session
 * - 'allow-project': allow this invocation and persist that same scope pattern to the project's
 *   local settings; the storage location is owned by the consuming layer (via `onProjectAllowTool`)
 */
export type TPermissionResult = TPermissionResultValue;

/**
 * Context a caller MAY attach to a permission ask beyond the call itself.
 *
 * `requester` says WHO is asking, when it is not the person's own turn — a background agent's tool
 * call forwarded to the person, say — so a surface can show "Background agent X wants to …" instead
 * of an unattributed prompt. `signal` cancels the ASK itself (not the tool call): a background task
 * that is stopped or whose child process exits while a person has not yet answered must not leave
 * that answer parked forever, so aborting it here settles the parked prompt denied and dismisses it
 * on every attached surface — the same fail-closed direction `checkPermission`'s own `signal` denies
 * on. `executionId` names the tool call the ask is about — the id its `tool_start`/`tool_end`
 * carry — so a surface can hold one row from the request to the call's end. Every field is
 * optional so every existing 2-arg handler stays a valid implementation.
 */
export interface IPermissionAskContext {
  readonly requester?: TPermissionRequester;
  readonly signal?: AbortSignal;
  readonly executionId?: string;
}

/**
 * Custom permission handler — called when a tool needs user approval.
 * Returns true to allow, false to deny, or 'allow-session' to remember for the session.
 */
export type TPermissionHandler = (
  toolName: string,
  toolArgs: TToolArgs,
  context?: IPermissionAskContext,
) => Promise<TPermissionResult>;

export interface IPermissionEnforcerOptions {
  readonly pathProtection?: IPathProtectionPolicy;
  sessionId: string;
  cwd: string;
  getPermissionMode: () => TPermissionMode;
  config: {
    /** `ask` patterns always ask, in every mode including bypassPermissions. */
    permissions: { allow: string[]; deny: string[]; ask?: string[] };
    hooks?: Record<string, unknown>;
  };
  /**
   * The OS sandbox the shell tools run under, when there is one: whether it confines a command and
   * lets it run without a prompt.
   */
  commandSandbox?: ICommandSandboxApproval;
  /**
   * Where `~` and `$HOME` point for the gate's path checks. Absent, the home directory is unknown:
   * a bare `~` is still refused as a critical target, but a path written under it is not expanded,
   * so it cannot match a protected path.
   */
  homeDirectory?: string;
  /**
   * Where a path a shell command names really is, symlinks followed (a host with a filesystem
   * supplies it). Absent, a command with a path operand is not read-only.
   */
  resolveInWorkspace?: TResolveInWorkspace;
  /** The host's canonical spelling of a directory; absent, a path is compared as written. */
  canonicalizePath?: (path: string) => string;
  /**
   * The rules BEFORE any preset contributed.
   *
   * Supplied by the composition root, never derived here. `config.permissions` already carries the
   * STARTUP preset's patterns, so capturing a base from it on the first live `/preset` would keep
   * the first preset's allowlist through every later switch — the accumulation the replace rule
   * exists to prevent, arriving through the base rather than through the merge. Absent ⇒ no preset
   * contributed, and `config.permissions` is itself the preset-free base.
   */
  presetFreePermissions?: { allow: readonly string[]; deny: readonly string[] };
  terminal: ITerminalOutput;
  permissionHandler?: TPermissionHandler;
  promptForApprovalFn?: (
    terminal: ITerminalOutput,
    toolName: string,
    toolArgs: TToolArgs,
  ) => Promise<TPermissionResult>;
  sessionLogger?: ISessionLogger;
  onToolExecution?: (event: {
    type: 'start' | 'end';
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    executionId?: string;
    /** The source's view of the result, for a surface that can host one; never model context. */
    view?: IToolAppView;
  }) => void;
  /** The executors that run hook handlers; required, there is no host default. */
  hookTypeExecutors: readonly IHookTypeExecutor[];
  /** Owns the hooks fired without awaiting them (PermissionDecision, PostToolUse). */
  trackBackground?: TTrackBackgroundHook;
  /** Absolute path to session transcript file — passed to PreToolUse hook inputs as transcript_path */
  transcriptPath?: string;
  /** Called when the user selects "allow for project" — persists the tool pattern to project settings. */
  onProjectAllowTool?: (toolName: string) => void;
  /**
   * A background/subagent task permission policy. It adds a ceiling (checked before bypass),
   * an ask-everything flag and the task's own lists to the one evaluator, so `deny`/`preapproved`/
   * `inherit-allowlist` still bind under a permissive mode. Absent → no policy constraints.
   */
  permissionPolicy?: TBackgroundPermissionPolicy;
  /**
   * The task's OWN declared allow/deny rules (distinct from the parent session's `config.permissions`
   * which `inherit-allowlist` inherits). `preapproved` consults these.
   */
  taskPermissions?: { allow?: readonly string[]; deny?: readonly string[] };
  /**
   * Judges, in `auto` mode, the calls the mode would otherwise ask a person about. Absent → the
   * session cannot enter `auto`.
   */
  permissionClassifier?: IPermissionClassifier;
  /** The session's side-call port, which the classifier judges through. Required with a classifier. */
  sideCall?: TSideCall;
}

/**
 * How a tool call ended, when it did not simply succeed.
 *
 * Three outcomes used to be indistinguishable from success at this type — a tool that THREW, a user
 * DENIAL, and a hook BLOCK — because each was returned as `{ success: true, data: '{"success":
 * false,…}' }`. Every consumer above had to parse English out of a string and guess, and all three
 * guesses were the same one.
 *
 * The framing the audit stated is the one kept here: **"never throw" is correct and "encode the
 * failure as success" is not — they are independent decisions.** Nothing below starts throwing.
 */
export type TToolFailureOutcome = 'threw' | 'denied' | 'hook-blocked';

/**
 * The failure envelope. `success: false` is the part consumers branch on; `outcome` is the part they
 * branch on when they need to know WHICH failure, and neither requires reading `data`.
 *
 * `data` keeps the JSON string it always carried, because the model is shown that text and changing
 * what it sees is a separate decision from making the envelope honest.
 */
export interface IToolFailureResult extends IToolResult {
  success: false;
  outcome: TToolFailureOutcome;
  error: string;
  data: string;
  metadata: Record<string, never>;
}

export function toolFailure(
  outcome: TToolFailureOutcome,
  error: string,
  /**
   * The payload, kept in the shape callers already parse.
   *
   * A CORRECTION, because the first version of this comment claimed something false and review
   * caught it. It said the model still sees `{ blocked: true, reason }` because `data` was
   * unchanged. It does not. `success: false` now reaches `ToolManager.executeTool`, which throws
   * `ToolExecutionError`; `ToolExecutionService` catches that and returns `{ success: false, error }`,
   * and the history writer renders a failed result as `Error: <message>`. So what the model reads
   * changed from the JSON payload to one error line.
   *
   * That change is INTENDED and is the point of the item: a blocked call is a failure, and the model
   * being told `Error: Blocked by hook — <reason>` is more honest than being handed a success-shaped
   * envelope it has to introspect. What was wrong was the claim that nothing changed, not the change.
   * The reason travels in `error`, so nothing is lost.
   */
  data?: unknown,
): IToolFailureResult {
  return {
    success: false as const,
    outcome,
    error,
    data: JSON.stringify(data ?? { success: false, output: '', error }),
    metadata: {},
  };
}

/**
 * What a crash announcement looks like, named rather than widened.
 *
 * The first version typed `announce` as taking a `Record<string, unknown>`, which the real
 * `onToolExecution` cannot be assigned to — parameter positions are contravariant — so the call site
 * reached for `as never`. A cast at a boundary is the boundary's type being wrong; this is the
 * subset of the event this function actually emits.
 */
export interface IToolCrashAnnouncement {
  type: 'end';
  toolName: string;
  toolArgs: TToolArgs;
  success: false;
  executionId?: string;
}

/**
 * The crash path, as one call: announce the failure to the listener and return an honest envelope.
 *
 * It lives beside the envelope rather than in the enforcer because this is the same subject as the
 * envelope — what a failed tool call looks like. Two things happen here
 * and both are the point: a catch that returned `success: true` AND emitted no end
 * event would leave a crash invisible to the caller and to anything watching.
 */
export function reportToolCrash(
  error: unknown,
  announce: ((event: IToolCrashAnnouncement) => void) | undefined,
  where: { toolName: string; toolArgs: TToolArgs; executionId?: string },
): IToolFailureResult {
  const message = error instanceof Error ? error.message : String(error);
  announce?.({
    type: 'end',
    toolName: where.toolName,
    toolArgs: where.toolArgs,
    success: false,
    executionId: where.executionId,
  });
  return toolFailure('threw', message);
}

/** A refusal that tells the model why, so it can take another route. */
export interface IPermissionRefusal {
  readonly message: string;
}

/** Returned when the user denies a permission prompt. */
export const PERMISSION_DENIED_RESULT = toolFailure(
  'denied',
  'Permission denied. The user did not approve this action.',
);

/** Maximum chars for any single tool output. Matches Claude Code's 30K limit. */
export const MAX_TOOL_OUTPUT_CHARS = 30_000;
