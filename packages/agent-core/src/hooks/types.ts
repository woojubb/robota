/**
 * Hook system types — Claude Code compatible event/hook model.
 */

import type { TModelEffortSelection } from '../interfaces/provider';

/**
 * Hook lifecycle events.
 *
 * `PreModelCall`, `PostModelCall`, and `PermissionDecision` are
 * INFORMATIONAL-ONLY: they are fired fire-and-forget from the turn owner at points it already
 * observes and their `runHooks` result is NOT awaited or consulted for gating. The sole BLOCKING
 * event is `PreToolUse`. The deny causes are enumerated once, in the catalog SSOT
 * `packages/agent-core/docs/HOOK-CATALOG.md` § "Blocking semantics" — cited here rather than
 * recounted, because two different groupings of the same set were in circulation and a second copy
 * is what let them drift. Which events enforce is recorded in `HOOK_ENFORCEMENT_POLICY`
 * (`./enforcement-policy.ts`); the catalog also gives per-event timing and fire sites.
 */
export type THookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'SessionStart'
  | 'SessionEnd'
  | 'Stop'
  | 'StopFailure'
  | 'PreCompact'
  | 'PostCompact'
  | 'UserPromptSubmit'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'WorktreeCreate'
  | 'WorktreeRemove'
  | 'PreModelCall'
  | 'PostModelCall'
  | 'PermissionDecision';

/** Claude Code compatible session end reasons. */
export type TSessionEndReason =
  'clear' | 'resume' | 'logout' | 'prompt_input_exit' | 'bypass_permissions_disabled' | 'other';

/** Command hook — executes a shell command */
export interface ICommandHookDefinition {
  type: 'command';
  command: string;
  /** Seconds the hook may run, from a millisecond to about 24 days; outside that it is not started. */
  timeout?: number;
}

/** HTTP hook — sends an HTTP request */
export interface IHttpHookDefinition {
  type: 'http';
  url: string;
  headers?: Record<string, string>;
  /** Seconds the hook may run, from a millisecond to about 24 days; outside that it is not started. */
  timeout?: number;
}

/** Prompt hook — evaluates a prompt via an AI model */
export interface IPromptHookDefinition {
  type: 'prompt';
  prompt: string;
  model?: string;
}

/** Agent hook — delegates to a subagent */
export interface IAgentHookDefinition {
  type: 'agent';
  agent: string;
  maxTurns?: number;
  timeout?: number;
}

/**
 * Guardrail hook — runs the registered guardrail SET in parallel and fails the turn
 * fast. The guardrail functions live in the `GuardrailExecutor` (registered by the consumer); this
 * data-only definition just selects which to run. Any failure maps onto the existing exit-code-2 /
 * `blocked` contract, so enforcement reuses the single `runHooks` → `runPreToolGate` path.
 */
export interface IGuardrailHookDefinition {
  type: 'guardrail';
  /** Names of registered guardrails to run; omitted = run ALL registered guardrails. */
  guardrails?: string[];
}

/** Discriminated union of all hook definition types */
export type THookDefinition =
  | ICommandHookDefinition
  | IHttpHookDefinition
  | IPromptHookDefinition
  | IAgentHookDefinition
  | IGuardrailHookDefinition;

/**
 * The verdict a guardrail returns. `pass: false` fails the turn fast (mapped to the
 * exit-code-2 / `blocked` hook contract).
 */
export interface IGuardrailResult {
  pass: boolean;
  /** Human-readable reason surfaced when `pass === false`. */
  reason?: string;
}

/**
 * A registerable guardrail — a pure MECHANISM that inspects the turn's hook input and
 * votes pass/block. The POLICY (what to check) is the consumer's. Guardrails in a set run in parallel
 * and the first `!pass` (or a thrown error — fail-safe) fails the turn fast.
 */
export type TGuardrail = (input: IHookInput) => IGuardrailResult | Promise<IGuardrailResult>;

/** A hook group — matcher + array of hook definitions */
export interface IHookGroup {
  /** Regex pattern to match tool name (empty string = match all) */
  matcher: string;
  hooks: THookDefinition[];
  /** Environment variables injected into hook child processes for this group */
  env?: Record<string, string>;
}

/** Complete hooks configuration: event → array of hook groups */
export type THooksConfig = Partial<Record<THookEvent, IHookGroup[]>>;

/** Input passed to hook commands via stdin */
export interface IHookInput {
  session_id: string;
  cwd: string;
  hook_event_name: THookEvent;
  tool_name?: string;
  tool_input?: Record<string, string | number | boolean | object>;
  tool_output?: string;
  /** Compaction trigger source (PreCompact/PostCompact only) */
  trigger?: 'auto' | 'manual';
  /** Compaction summary text (PostCompact only) */
  compact_summary?: string;
  /** User message text (UserPromptSubmit only) */
  user_message?: string;
  /** User prompt text — Claude Code compatible alias for user_message (UserPromptSubmit only) */
  prompt?: string;
  /** Assistant response text (Stop only) */
  response?: string;
  /** Last assistant message text (StopFailure only) */
  last_assistant_message?: string;
  /** Stop hook recursion guard (Stop/StopFailure only) */
  stop_hook_active?: boolean;
  /** Session end reason (SessionEnd only) */
  reason?: TSessionEndReason | string;
  /** Session transcript path when available (SessionEnd/SubagentStop only) */
  transcript_path?: string;
  /** Subagent identifier (SubagentStart/SubagentStop only) */
  agent_id?: string;
  /** Subagent type/name (SubagentStart/SubagentStop only) */
  agent_type?: string;
  /** Subagent transcript path when available (SubagentStop only) */
  agent_transcript_path?: string;
  /**
   * The transcript at `transcript_path` / `agent_transcript_path` is sealed: its bytes are
   * ciphertext without the keys, and a hook is never given plaintext (SubagentStart/SubagentStop
   * only). `last_assistant_message` still carries a subagent's final output.
   */
  transcript_sealed?: true;
  /** Permission mode at the time of the event (e.g. "default", "plan", "acceptEdits", "bypassPermissions", "auto") */
  permission_mode?: string;
  /**
   * Provider model identifier for the model call (PreModelCall/PostModelCall only).
   * Informational.
   */
  model?: string;
  /**
   * Provider name for the model call (PreModelCall/PostModelCall only).
   * Informational.
   */
  provider?: string;
  /**
   * Model-effort selection for the model call (PreModelCall/PostModelCall only).
   * Informational; `auto` remains provider-default selection.
   */
  effort?: TModelEffortSelection;
  /** Agentic round index for the model call (PreModelCall/PostModelCall only). Informational. */
  round?: number;
  /**
   * Reported permission decision (PermissionDecision only) — the value `evaluatePermission` returned
   * (`'auto' | 'approve' | 'deny'`). Informational. This REPORTS a decision already made;
   * it neither extends `TPermissionDecision` nor the internal `IRunHooksResult.permissionDecision`, and
   * the hook cannot change the outcome.
   */
  permission_decision?: string;
  /** Additional environment variables to pass to hook child processes */
  env?: Record<string, string>;
}

/**
 * Why a hook execution could not produce a verdict.
 *
 * The distinction these six names carry is the one the exit-code channel could not: a hook that
 * DECIDED versus one that never got to. Which of the six it was is diagnostic detail; that it was
 * any of them is what an enforcing consumer acts on.
 */
export type THookErrorKind =
  /** The executor's own deadline elapsed before the hook answered. */
  | 'timeout'
  /** The process or transport never started (ENOENT, EACCES, a `timeout` no timer holds). */
  | 'spawn-failure'
  /** It started and failed mid-flight — network drop, provider error, session failure. */
  | 'transport-failure'
  /** A well-formed response carrying a non-2xx status. */
  | 'http-status'
  /** A response arrived and could not be decoded into a verdict. */
  | 'malformed-response'
  /** The process exited with a code that is neither 0 nor 2, or was killed by a signal. */
  | 'nonzero-exit';

/** The hook approved. Its stdout carries the Claude Code response protocol, which the runner decodes. */
export interface IHookAllowOutcome {
  readonly outcome: 'allow';
  /** Which executor produced this outcome — preserved for diagnostics. */
  readonly source: THookDefinition['type'];
  readonly stdout: string;
}

/** The hook decided to block, and said why. */
export interface IHookDenyOutcome {
  readonly outcome: 'deny';
  /** Which executor produced this outcome — preserved for diagnostics. */
  readonly source: THookDefinition['type'];
  readonly reason: string;
}

/**
 * The hook rendered no verdict.
 *
 * This is NOT a third verdict — it is the absence of one, and the policy for what an enforcing event
 * does about it is deliberately not encoded here.
 */
export interface IHookErrorOutcome {
  readonly outcome: 'error';
  /** Which executor produced this outcome — preserved for diagnostics. */
  readonly source: THookDefinition['type'];
  readonly kind: THookErrorKind;
  readonly reason: string;
}

/**
 * The decoded result of one hook execution.
 *
 * It replaces an `{ exitCode, stdout, stderr }` record whose only channel for a failure was a
 * number, which forced every failure to be coerced into a verdict: a truthy non-boolean `ok` read
 * as allow and disabled the gate, while a falsy or missing one read as deny and blocked the user's
 * tool call on a decision no hook made. Making the third outcome representable is what removes the
 * coercion — a malformed response is now `error`, which is neither.
 */
export type THookOutcome = IHookAllowOutcome | IHookDenyOutcome | IHookErrorOutcome;

/** Strategy interface for hook type executors */
export interface IHookTypeExecutor {
  /** The hook type this executor handles */
  type: THookDefinition['type'];
  /** Execute a hook definition with the given input */
  execute(definition: THookDefinition, input: IHookInput): Promise<THookOutcome>;
}
