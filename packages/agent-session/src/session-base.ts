import { requireExecutionRoot } from './execution-root.js';
import { ManagedContinuation } from './managed-continuation.js';
import { MANAGED_AUTO_REFUSAL } from './managed-helper.js';
import { SessionBusyError, TurnClaim } from './turn-claim.js';
import {
  executionCapabilities,
  isManagedRunProvider,
  modelStepProvider,
  requireCapability,
} from '@robota-sdk/agent-core';

import type { ContextWindowTracker, TAutoCompactThreshold } from './context-window-tracker.js';
import type { CompactionOrchestrator } from './compaction-orchestrator.js';
import type { PermissionEnforcer } from './permission-enforcer.js';
import type { IPermissionDenial } from './permission-denial-log.js';
import type { ISystemPromptManifest } from '@robota-sdk/agent-interface/session';
import type {
  ConversationAgent,
  IAIProvider,
  TExecutionProvider,
  IContextWindowState,
  IExecutionCapabilities,
  IHistoryEntry,
  IToolSchema,
  TModelEffort,
  TModelEffortSelection,
  TPermissionMode,
  TToolParameters,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

export abstract class SessionBase {
  abstract assertInputAllowed(): void;
  protected abstract readonly agent: ConversationAgent;
  protected abstract readonly permissionEnforcer: PermissionEnforcer;
  protected abstract readonly contextTracker: ContextWindowTracker;
  protected abstract readonly compactionOrchestrator: CompactionOrchestrator;
  protected abstract permissionMode: TPermissionMode;
  protected abstract activePresetId: string;
  protected abstract parallelSubagentsEnabled: boolean;
  protected abstract readonly sessionId: string;
  protected abstract readonly aiProvider: TExecutionProvider;
  protected helperProvider: IAIProvider | undefined;
  protected permissionClassifierFromHelper = false;
  protected abstract readonly toolSchemas: IToolSchema[];
  protected abstract model: string;
  protected abstract systemMessage: string;
  protected abstract systemPromptManifest: ISystemPromptManifest | undefined;
  protected abstract messageCount: number;
  /** The session's execution root — owned here, with the check that it was supplied. */
  protected readonly cwd: string;

  protected constructor(cwd: string) {
    this.cwd = requireExecutionRoot(cwd);
  }
  /**
   * The turn currently running, and its owner. Was a bare `AbortController | null` that
   * `run()` overwrote, which is why `abort()` and `isRunning()` below could answer about a turn that
   * was not the one in flight. See `turn-claim.ts`.
   */
  protected readonly turnClaim = new TurnClaim();
  protected readonly managedContinuation = new ManagedContinuation();
  private readonly permissionModeGuards = new Set<(next: TPermissionMode) => void>();

  getPermissionMode(): TPermissionMode {
    return this.permissionMode;
  }

  /** Change the active permission mode — future tool calls will use the new mode. */
  setPermissionMode(mode: TPermissionMode): void {
    for (const guard of this.permissionModeGuards) guard(mode);
    this.permissionMode = mode;
  }

  /** Register a synchronous policy check at the single session-mode mutation boundary. */
  addPermissionModeGuard(guard: (next: TPermissionMode) => void): () => void {
    this.permissionModeGuards.add(guard);
    return () => this.permissionModeGuards.delete(guard);
  }

  /** Read the active preset id (runtime state). */
  getActivePresetId(): string {
    return this.activePresetId;
  }

  /**
   * Set the active preset id. PURE STATE — this only records which preset is active;
   * it does not re-apply any preset options (permission/model/persona). Higher layers
   * own re-application.
   */
  setActivePresetId(id: string): void {
    this.activePresetId = id;
  }

  /** Whether subagent dispatch is currently allowed for this session (runtime gate). */
  getParallelSubagentsEnabled(): boolean {
    return this.parallelSubagentsEnabled;
  }

  /** Toggle subagent dispatch live. Only effective if the agent runtime was built at assembly. */
  setParallelSubagentsEnabled(enabled: boolean): void {
    this.parallelSubagentsEnabled = enabled;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  /**
   * The session's execution root.
   *
   * Readable because a caller that derives something FROM the session — a fork, a subagent, a hook
   * input — must be able to ask which root this session actually runs in. Re-deriving it from
   * `process.cwd()` is how the two silently diverged.
   */
  getCwd(): string {
    return this.cwd;
  }

  getSystemMessage(): string {
    return this.systemMessage;
  }

  /** The sections the live system message was composed from; `undefined` when that is not known. */
  getSystemPromptManifest(): ISystemPromptManifest | undefined {
    return this.systemPromptManifest;
  }

  /**
   * Replace the active system message and propagate it so the next provider request carries it.
   * Records the live value on `this.systemMessage` (re-injected on compaction) and delegates to
   * `ConversationAgent.updateSystemPrompt`, which updates the single-source `config.systemMessage` and the live
   * conversation store head. The system prompt is an agent-level concern, not model config, so this
   * does not route through `setModel`. Used by persona application, the self-verification toggle, and
   * AGENTS.md/CLAUDE.md staleness refresh.
   *
   * The manifest describes the message it arrives with. A caller that cannot say what the message
   * was composed from passes none, and the session then reports that it does not know — never the
   * previous message's sections.
   */
  updateSystemMessage(newMessage: string, manifest?: ISystemPromptManifest): void {
    this.assertInputAllowed();
    this.systemMessage = newMessage;
    this.systemPromptManifest = manifest;
    this.agent.updateSystemPrompt(newMessage);
  }

  /**
   * Re-apply model options to the live session (model/effort re-application seam).
   *
   * Propagates model/effort/temperature/maxOutputTokens to the agent via `agent.setModel` so the
   * next call reflects them, and updates `this.model` to keep `getModelId()` accurate. The preset
   * `maxOutputTokens` field maps to the agent's `maxTokens` channel. Absent fields are left untouched.
   */
  async applyModelOptions(options: {
    model?: string;
    effort?: TModelEffortSelection;
    temperature?: number;
    maxOutputTokens?: number;
  }): Promise<void> {
    // A change the provider cannot take is refused by the capability it needs, before anything moves.
    const nextModel = options.model ?? this.model;
    if (nextModel !== this.model)
      requireCapability(this.aiProvider, 'reconfiguration', 'changing the model');
    for (const [name, value] of Object.entries({
      effort: options.effort,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
    }))
      if (value !== undefined) requireCapability(this.aiProvider, 'requestOptions', name);
    // `setModel` requires the agent to be fully initialized. On a fresh interactive session the
    // agent initializes lazily on the first `run()`, so a live model change before any message
    // (e.g. `/preset` right after launch) would otherwise hit the "must be fully initialized"
    // guard. Bring the agent to a ready state first — idempotent and side-effect-free.
    await this.agent.ensureReady();
    if (this.turnClaim.isRunning()) {
      throw new SessionBusyError('Cannot change the model while a session operation is active');
    }
    // The system prompt is not model config; it is updated independently via updateSystemMessage.
    this.agent.setModel({
      provider: this.aiProvider.name,
      model: nextModel,
      ...(options.effort !== undefined && { effort: options.effort }),
      ...(options.temperature !== undefined && { temperature: options.temperature }),
      ...(options.maxOutputTokens !== undefined && { maxTokens: options.maxOutputTokens }),
    });
    this.setActiveModel(nextModel);
  }

  protected setActiveModel(model: string): void {
    this.model = model;
    this.contextTracker.setModel(model);
    this.compactionOrchestrator.setModel(model);
  }

  /** Read the selection for the next model call; provider default remains `auto`. */
  getModelEffort(): TModelEffortSelection {
    // Some lightweight session doubles intentionally implement only the execution surface. Keep
    // this read-only projection total for those callers; the real ConversationAgent instance exposes getModel.
    const getModel = (
      this.agent as ConversationAgent & { getModel?: () => { effort?: TModelEffortSelection } }
    ).getModel;
    if (getModel === undefined) return 'auto';
    try {
      return getModel.call(this.agent).effort ?? 'auto';
    } catch (error) {
      // Preserve the agent's own [LIFECYCLE] error when a destroyed agent is subsequently run.
      if (error instanceof Error && /disposed/i.test(error.message)) return 'auto';
      throw error;
    }
  }

  /** Run an operation with a temporary effort override and restore it on every exit path. */
  async withScopedModelEffort<T>(effort: TModelEffort, operation: () => Promise<T>): Promise<T> {
    const previous = this.getModelEffort();
    await this.applyModelOptions({ effort });
    try {
      return await operation();
    } finally {
      await this.applyModelOptions({ effort: previous });
    }
  }

  /**
   * Re-apply the agent's identity label to a LIVE session.
   *
   * A preset's `agentName` reached the agent only at construction, so
   * starting with a preset set the name while switching to the SAME preset mid-session left the old
   * one — one preset with two answers, decided by when it was chosen.
   *
   * Goes through `updateConfiguration`, the agent's own config seam: the agent's `name` reads THROUGH
   * its config, so writing the config is the whole rename and no copy is left stale.
   */
  async applyAgentName(name: string): Promise<void> {
    await this.agent.updateConfiguration({ name });
  }

  getToolSchemas(): IToolSchema[] {
    return this.toolSchemas;
  }

  getMessageCount(): number {
    return this.messageCount;
  }

  /** Get tools that have been session-approved (via "Allow always" choice). */
  /**
   * Re-apply a preset's tool lists to the live enforcer.
   *
   * The BASE it composes onto is the session's configured rules minus whatever a previous preset
   * contributed — which is why the enforcer keeps the original: an allowlist REPLACES the preset
   * layer's contribution rather than accumulating across successive `/preset` switches, while a
   * denial UNIONS because it must not be weakened by a later layer that forgot to repeat it.
   */
  applyPresetToolLists(preset: {
    allowedTools?: readonly string[];
    deniedTools?: readonly string[];
  }): void {
    this.permissionEnforcer.applyPresetToolLists(preset);
  }

  /**
   * The rules this session's gate reads right now — settings, preset lists and command auto-allows
   * together — so a subagent inherits what the parent actually enforces. Session-scoped
   * "allow always" consent is not included: it was given for this session's context.
   */
  getPermissionRules(): { allow: string[]; deny: string[]; ask: string[] } {
    const rules = this.permissionEnforcer.currentPermissionRules();
    return { allow: [...rules.allow], deny: [...rules.deny], ask: [...rules.ask] };
  }

  getSessionAllowedTools(): string[] {
    return this.permissionEnforcer.getSessionAllowedTools();
  }

  /**
   * Decide an action that reaches `toolName`'s effect by another route (a command that starts a
   * process), so that route cannot be a way around the tool's own permission: the PreToolUse hooks
   * and guardrails, then the rules, mode, remembered consent and the prompt. The command sandbox's
   * auto-approval never applies, because the action does not run inside that sandbox.
   */
  checkToolPermission(
    toolName: string,
    toolParameters: TToolParameters,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.permissionEnforcer.checkDelegatedToolCall(toolName, toolParameters, signal);
  }

  /** `auto` mode hands decisions to a classifier, so a session without one cannot enter it. */
  protected requireClassifierFor(mode: TPermissionMode): void {
    if (mode !== 'auto') return;
    if (!executionCapabilities(this.aiProvider).modelRequests && !this.managedAutoAllowed()) {
      throw new Error(MANAGED_AUTO_REFUSAL);
    }
    if (!this.permissionEnforcer.hasPermissionClassifier()) {
      throw new Error('Auto mode is unavailable: this session has no permission classifier.');
    }
  }

  /** The classifier was built only from the explicit helper and the managed provider isolates it. */
  protected managedAutoAllowed(): boolean {
    const provider = this.aiProvider;
    return (
      isManagedRunProvider(provider) &&
      provider.isolatesHelperRequests === true &&
      this.permissionClassifierFromHelper &&
      this.permissionEnforcer.hasPermissionClassifier()
    );
  }

  /** The explicit model-step provider for the host's side requests, if one was configured. */
  getHelperProvider(): IAIProvider | undefined {
    return this.helperProvider;
  }

  /**
   * Let the call behind a classifier denial (by its index in the recent denials) run once when the
   * model tries it again. Returns the denial, or `undefined` when the index names no classifier
   * denial.
   */
  retryPermissionDenial(index: number): IPermissionDenial | undefined {
    return this.permissionEnforcer.allowRetryOfDenial(index);
  }

  /** The calls this session refused, most recent first. */
  getRecentPermissionDenials(): readonly IPermissionDenial[] {
    return this.permissionEnforcer.getRecentDenials();
  }

  clearSessionAllowedTools(): void {
    this.permissionEnforcer.clearSessionAllowedTools();
  }

  /** Abort the currently running execution. No-op if nothing is running. */
  abort(): void {
    this.turnClaim.abort();
  }

  isRunning(): boolean {
    return this.turnClaim.isRunning();
  }

  getContextState(): IContextWindowState {
    return this.contextTracker.getContextState();
  }

  /** Estimate context usage from current conversation history (used after session restore). */
  syncContextFromHistory(): void {
    this.contextTracker.updateFromHistory(this.agent.getHistory());
  }

  getAutoCompactThreshold(): TAutoCompactThreshold {
    return this.contextTracker.getAutoCompactThreshold();
  }

  setAutoCompactThreshold(threshold: number | false): void {
    if (threshold !== false)
      requireCapability(this.aiProvider, 'compaction', 'an automatic compaction threshold');
    this.contextTracker.setAutoCompactThreshold(threshold);
  }

  getHistory(): TUniversalMessage[] {
    return structuredClone(this.agent.getHistory());
  }

  getFullHistory(): IHistoryEntry[] {
    return structuredClone(this.agent.getFullHistory());
  }

  getSessionTokenUsage(): { inputTokens: number; outputTokens: number } | undefined {
    let inputTokens = 0;
    let outputTokens = 0;
    let found = false;
    for (const entry of this.getFullHistory()) {
      if (entry.category !== 'event' || entry.type !== 'usage-summary') continue;
      const snap = entry.data as { promptTokens?: number; completionTokens?: number } | undefined;
      inputTokens += snap?.promptTokens ?? 0;
      outputTokens += snap?.completionTokens ?? 0;
      found = true;
    }
    return found ? { inputTokens, outputTokens } : undefined;
  }

  getModelId(): string {
    return this.model;
  }

  /** What the current provider lets the host do. */
  getExecutionCapabilities(): IExecutionCapabilities {
    return executionCapabilities(this.aiProvider);
  }

  /**
   * The tool schemas the model is offered at the next request.
   *
   * The offered set, not the registered one: a deferred tool that has not been loaded is absent,
   * because it is absent from the request. `/context` reads this to report what the tool schemas
   * actually cost, which is the only surface that makes deferral's saving observable.
   */
  getOfferedToolSchemas(): IToolSchema[] {
    return this.agent.getOfferedToolSchemas();
  }

  /** Legacy model-step accessor; refuses a managed provider instead of exposing a fake chat method. */
  getProvider(): IAIProvider {
    return modelStepProvider(this.aiProvider, 'the model-step provider accessor');
  }

  /** Current provider of either execution kind. */
  getExecutionProvider(): TExecutionProvider {
    return this.aiProvider;
  }

  getProviderId(): string {
    return this.aiProvider.name;
  }

  /** Add an event entry to history (not a chat message) */
  addHistoryEntry(entry: IHistoryEntry): void {
    this.assertInputAllowed();
    this.agent.addHistoryEntry(entry);
  }

  /** Inject a message into conversation history without execution (used for session restore). */
  injectMessage(
    role: 'user' | 'assistant' | 'system' | 'tool',
    content: string,
    options?: { toolCallId?: string; name?: string },
  ): void {
    this.assertInputAllowed();
    this.agent.injectMessage(role, content, options);
  }

  /**
   * Inject a full TUniversalMessage preserving all fields (toolCalls, toolCallId, null content).
   * Used during session restore to correctly reconstruct tool_use+tool_result pairs.
   */
  injectRawMessage(msg: TUniversalMessage): void {
    this.assertInputAllowed();
    this.agent.injectRawMessage(msg);
  }

  clearHistory(): void {
    this.assertInputAllowed();
    this.agent.clearHistory();
    this.managedContinuation.end();
    this.contextTracker.reset();
  }
}
