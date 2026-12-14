import type { TTextDeltaCallback, TThinkingDeltaCallback, TToolChoice } from './provider';
import type { IRunTraceContext } from './trace-context';
import type { TMetadata } from './types';
import type { TStructuredOutputSchema } from '../schema/structured-output';
import type { IExecutionJournal, IRecoverableExecutionJournal } from './execution-journal';

/**
 * The per-RUN contract: what one `run()` may override or observe, as distinct from the agent's
 * standing configuration in `IAgentConfig`.
 *
 * Declared apart from `agent.ts`. The two execution-event types come along because
 * `onExecutionEvent` is their only consumer — leaving them behind would make this module import
 * back from `agent.ts`.
 */

export type TExecutionEventData = Record<string, unknown>;

export type TExecutionEventCallback = (event: string, data: TExecutionEventData) => void;

/**
 * Agent run options - type-safe interface for all agent execution options
 */
export interface IRunOptions {
  /** Run-scoped temperature override — wins over `defaultModel.temperature`. */
  temperature?: number;
  /** Run-scoped max output tokens override — wins over `defaultModel.maxTokens`. */
  maxTokens?: number;
  /**
   * Run-scoped tool-invocation directive — wins over `defaultModel.toolChoice`.
   * `'auto'` (model decides), `'none'` (suppress tool calls), `'required'` (must call some
   * tool), or `{ tool: name }` (must call the named tool; the name is validated against the
   * run's tool list and a miss throws). Forcing applies to the run's first model call only;
   * rounds after tool results revert to `'auto'` (see `TToolChoice`).
   */
  toolChoice?: TToolChoice;
  /**
   * Leave a provider's own hosted tools (a vendor-run web search) out of this run's requests. They
   * run at the vendor and never pass the permission gate, so a run whose tools a policy restricts
   * must not reach them.
   */
  withholdHostedTools?: boolean;
  sessionId?: string;
  userId?: string;
  /**
   * Who this run is attributed to, for display. Per-run because it changes
   * per turn — one session serves the operator and any peer addressing it. Never authorization.
   */
  driverId?: string;
  /**
   * Where this run's turn came from (a peer's message, an external event, an agent wake-up), stored
   * beside `driverId` on the user message so a transcript carried elsewhere still says it. Display
   * only, like `driverId`; absent for the operator's own turn.
   */
  turnSource?: string;
  metadata?: TMetadata;
  /**
   * Run-scoped EPHEMERAL system context. A transient system-role block included in THIS
   * run's provider request(s) only — it is **never written to the conversation store**. An explicitly
   * configured execution journal records it as request/recovery state. It does not bloat conversation
   * history or force a static-system-prompt rebuild. Content-free neutral channel: the
   * caller decides what to put here (e.g. per-turn recalled memory). Absent ⇒ no change.
   */
  ephemeralSystemContext?: string;
  /**
   * Host-owned trace context for this run's provider calls. Each invoked call — forced summary
   * included, cache hits excluded — gets a `traceparent` whose parent is that call's own span, and
   * only an adapter whose origin is listed sends it. Never recorded in execution events.
   */
  traceContext?: IRunTraceContext;
  /**
   * AbortSignal for cancelling execution. Aborting an in-flight run does not throw: `run()` resolves
   * (and `runStream()` returns) the last assistant text the turn committed before the abort, possibly
   * `''`; a reply cut off mid-stream is kept in history with `state: 'interrupted'`. Read
   * `signal.aborted` to tell an interrupted run from a completed one.
   */
  signal?: AbortSignal;
  /** Join an aborted/timed-out provider call before completing; an uncooperative call may remain pending. */
  awaitProviderSettlement?: boolean;
  /** Per-run streaming text callback. Prefer this over mutating provider callback state. */
  onTextDelta?: TTextDeltaCallback;
  /** Per-run reasoning-text callback. Reasoning is never part of the reply or the history. */
  onThinkingDelta?: TThinkingDeltaCallback;
  /** Per-run replay event callback for provider/tool execution boundaries. */
  onExecutionEvent?: TExecutionEventCallback;
  /** Awaited model/tool admission and result records. Failures terminate this run. */
  executionJournal?: IExecutionJournal;
  /**
   * Maximum execution rounds for this run. A **round** is one provider (model) call plus the
   * execution of every tool call that reply requested; a reply with no tool calls ends the loop,
   * so a plain Q&A turn is exactly 1 round. This caps model/tool cycles within ONE `run()` — it is
   * not a tool-count limit and not a multi-turn conversation limit. When the cap is hit the run
   * stops after the current round. Use 0 for no core round cap. Defaults to
   * `IAgentConfig.maxExecutionRounds`.
   */
  maxExecutionRounds?: number;
  /** Max times the same tool may be called with identical input before aborting. Unset = no limit. */
  maxSameToolInputs?: number;
  /**
   * Treat a turn that ends in tool calls (no trailing text) as a valid completion instead of
   * forcing one extra provider call to generate a summary. For decision-agent patterns
   * (router/orchestrator/classifier) the tool call IS the answer — this removes the one-call tax.
   * The summary call is the one made when the round cap ends the loop on a tool round; before the cap
   * the model is called again after tool results as usual, so a decision agent sets
   * `maxExecutionRounds` too (e.g. `1`). The run resolves with the turn's text, or `''` when it
   * ended in tool results (consumers read the outcome from those results), and rejects with
   * `EmptyCompletionError` when it produced neither text nor a tool result.
   */
  allowToolOnlyCompletion?: boolean;
  /**
   * Schema-enforced structured output. Accepts a Zod schema or an explicit
   * `{ jsonSchema }` wrapper. `run` then resolves to the validated, typed object instead of a
   * string: the schema is forwarded to the provider's native structured-output surface where one
   * exists, and the final response is always parsed and validated core-side; a violation triggers
   * a bounded retry with the validation issues fed back as the next turn's input. Every attempt is
   * a real conversation turn (history stays append-only). Exhausted retries throw
   * `StructuredOutputError`.
   */
  output?: TStructuredOutputSchema;
  /**
   * Retry budget for structured output validation failures — the number of additional attempts
   * after the first (default 2). Only meaningful with `output` set.
   */
  outputRetries?: number;
}

/**
 * Derived from the managed option table: exactly the run options a managed turn honours, with the
 * ones the host cannot do without required. Every other option is refused by the capability it needs.
 */
export type IManagedRunOptions = Required<Pick<IRunOptions, 'signal' | 'sessionId'>> &
  Pick<
    IRunOptions,
    | 'userId'
    | 'driverId'
    | 'turnSource'
    | 'metadata'
    | 'onThinkingDelta'
    | 'onExecutionEvent'
    | 'maxSameToolInputs'
  > & { readonly executionJournal: IRecoverableExecutionJournal };
