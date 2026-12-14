import { ConversationAgentBase } from './conversation-agent-base';
import { validateAgentConfig } from './agent-config-manager';
import { createConfiguredTools, createConversationId } from './agent-construction';
import { resolveContextWindow } from '../context/context-window';
import { createAgentDelegates } from './agent-delegate-factory';
import {
  emitCreatedEvent,
  emitAgentEvent,
  buildOwnerPath,
  createModuleEventEmitter,
} from './agent-events';
import { agentRun, agentRunStream, type IAgentExecutionDeps } from './agent-execution';
import { agentRunStructured, agentRunStreamStructured } from './agent-execution-structured';
import {
  getHistory,
  getFullHistory,
  addHistoryEntry,
  clearHistory,
  injectMessage,
  injectRawMessage,
} from './agent-history';
import { createConfiguredProviders, performDoAsyncInit } from './agent-initializer';
import { buildAgentStats, destroyAgent, type IDestroyResult } from './agent-lifecycle';
import { RunQueue } from './agent-run-queue';
import { SideCallLedger, runSideCall } from './agent-side-call';
import { DEFAULT_ABSTRACT_EVENT_SERVICE, bindWithOwnerPath } from '../event-service/index';
import { AgentFactory } from '../managers/agent-factory';
import { ConversationHistory } from '../managers/conversation-history-manager';
import { ModuleRegistry } from '../managers/module-registry';
import { normalizeStructuredOutput } from '../schema/structured-output';
import { createLogger, type ILogger } from '../utils/logger';

import type { AgentConfigManager } from './agent-config-manager';
import type {
  IResumeExecutionOptions,
  IResumeToolCallsOptions,
  IResumeToolCallsResult,
} from '../interfaces/execution-journal';
import type { IModelConfig, IConfigurationSnapshot } from './agent-types';
import type { AbstractTool, IToolWithEventService } from '../abstracts/abstract-tool';
import type {
  TUniversalMessage,
  IAgentConfig,
  TAgentExecutionConfig,
  IRunOptions,
  IManagedRunOptions,
  IAgent,
  TRunOptionsWithOutput,
} from '../interfaces/agent';
import type { IEventService, IAgentEventData } from '../interfaces/event-service';
import type { IHistoryEntry } from '../interfaces/messages';
import type { ISideCallRequest } from '../interfaces/side-call';
import type {
  IAIProvider,
  IToolSchema,
  IProviderRegistrationOptions,
} from '../interfaces/provider';
import type { IManagedTurnAdmission, TExecutionProvider } from '../interfaces/managed-provider';
import { isManagedRunProvider } from '../interfaces/managed-provider';
import { modelStepProvider, requireCapability } from '../interfaces/execution-capabilities';
import type { TExecutionCapability } from '../interfaces/execution-capabilities';
import type {
  IToolExecutionContext,
  IToolExecutionResult,
  TToolParameters,
} from '../interfaces/tool';
import type { AIProviders } from '../managers/ai-provider-manager';
import type { Tools } from '../managers/tool-manager';
import type { EventEmitterPlugin } from '../plugins/event-emitter-plugin';
import type { IJsonSchemaOutput } from '../schema/structured-output';
import type { ExecutionService } from '../services/execution-service';
import { assertManagedOptionTables } from '../services/execution-managed-run';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import type { ZodType, TypeOf } from 'zod';

export type { TAgentStatsMetadata } from './agent-config-manager';

/** @public */
export class ConversationAgent
  extends ConversationAgentBase
  implements IAgent<IAgentConfig, IRunOptions, TUniversalMessage>
{
  public readonly version: string = '1.0.0';

  private aiProviders: AIProviders;
  private tools: Tools;
  private agentFactory: AgentFactory;
  private conversationHistory: ConversationHistory;
  private moduleRegistry: ModuleRegistry;
  private eventEmitter: EventEmitterPlugin;
  private executionService!: ExecutionService;
  private eventService: IEventService;
  private agentEventService: IEventService;
  private conversationId: string;
  private logger: ILogger;
  private initializationPromise?: Promise<void> | undefined;
  /** Terminal state: once destroyed, run/runStream reject and re-init is impossible. */
  private destroyed = false;
  private isFullyInitialized = false;
  private startTime: number;
  private configVersion: number = 1;
  private configUpdatedAt: number = Date.now();
  private configManager!: AgentConfigManager;

  constructor(config: TAgentExecutionConfig) {
    super();
    this.config = config;
    this.conversationId = createConversationId(config);
    // `config.logging` is PER-AGENT and used to be applied with `setGlobalLogLevel`,
    // which is process-wide — so one agent built with `{ enabled: false }` silenced every other
    // agent, and every other package, from a constructor. The level belongs to this agent's logger.
    const logLevel =
      config.logging?.enabled === false ? ('silent' as const) : config.logging?.level;
    this.logger = createLogger('ConversationAgent', logLevel ? { level: logLevel } : {});
    this.startTime = Date.now();

    validateAgentConfig(config);
    this.config = {
      ...config,
      aiProviders: [...config.aiProviders],
      defaultModel: structuredClone(config.defaultModel),
      ...(config.providerOwnership ? { providerOwnership: { ...config.providerOwnership } } : {}),
    };

    this.aiProviders = createConfiguredProviders(config); // See its docblock for why here
    this.tools = createConfiguredTools(
      () => this.config,
      () =>
        resolveContextWindow(
          this.config.contextMaxTokens,
          this.aiProviders.getCurrentExecutionProviderInstance(),
          this.config.defaultModel.model,
        ),
    );
    this.agentFactory = new AgentFactory();
    this.conversationHistory = new ConversationHistory();
    this.eventEmitter = createModuleEventEmitter();
    this.moduleRegistry = new ModuleRegistry(this.eventEmitter);

    this.eventService = config.eventService || DEFAULT_ABSTRACT_EVENT_SERVICE;
    this.agentEventService = bindWithOwnerPath(this.eventService, {
      ownerType: 'agent',
      ownerId: this.conversationId,
      ownerPath: buildOwnerPath(this.conversationId, this.config.executionContext),
    });

    const delegates = createAgentDelegates({
      getName: () => this.name,
      getModuleRegistry: () => this.moduleRegistry,
      getLogger: () => this.logger,
      getIsFullyInitialized: () => this.isFullyInitialized,
      ensureFullyInitialized: () => this.ensureFullyInitialized(),
      getExecutionService: () => this.executionService,
      getAiProviders: () => this.aiProviders,
      getTools: () => this.tools,
      getEventService: () => this.eventService,
      getConfig: () => this.config,
      setConfig: (c) => {
        this.config = c;
      },
      getConfigVersion: () => this.configVersion,
      incrementConfigVersion: () => ++this.configVersion,
      getConfigUpdatedAt: () => this.configUpdatedAt,
      setConfigUpdatedAt: (t) => {
        this.configUpdatedAt = t;
      },
      emitAgentEvent: (t, d) => this.emitAgentEvent(t, d as Omit<IAgentEventData, 'timestamp'>),
    });
    this.moduleManager = delegates.moduleManager;
    this.pluginManager = delegates.pluginManager;
    this.configManager = delegates.configManager;
    emitCreatedEvent(this.config, (t, d) => this.emitAgentEvent(t, d));
  }

  /**
   * Build the asynchronous half — modules, plugins, the execution service — WITHOUT running a turn.
   * Idempotent. The provider registry and current model are NOT part of it: they are established by
   * the constructor, so reading or changing the model never needs this first.
   */
  async ensureReady(): Promise<void> {
    await this.ensureFullyInitialized();
  }

  /** Reconfigure non-routing options without diverging from the live provider registry. */
  override async configure(config: TAgentExecutionConfig): Promise<void> {
    this.assertNotDestroyed();
    this.assertProviderSelectionMutable();
    validateAgentConfig(config);
    const selected = config.aiProviders.find(
      (provider) => provider.name === config.defaultModel.provider,
    );
    if (selected) requireCapability(selected, 'reconfiguration', 'reconfigure the agent');
    const current = this.aiProviders.getCurrentProvider();
    const registered = this.aiProviders.getExecutionProviders();
    const ownershipOf = (ownership: TAgentExecutionConfig['providerOwnership'], name: string) =>
      ownership && Object.hasOwn(ownership, name) ? ownership[name] : 'owned';
    if (
      !current ||
      current.provider !== config.defaultModel.provider ||
      current.model !== config.defaultModel.model ||
      config.aiProviders.length !== Object.keys(registered).length ||
      new Set(config.aiProviders.map((provider) => provider.name)).size !==
        config.aiProviders.length ||
      config.aiProviders.some(
        (provider) =>
          registered[provider.name] !== provider ||
          ownershipOf(config.providerOwnership, provider.name) !==
            ownershipOf(this.config.providerOwnership, provider.name),
      )
    ) {
      throw new Error(
        'configure cannot change provider registration or selection; use the provider and model APIs',
      );
    }
    await super.configure({
      ...config,
      aiProviders: [...config.aiProviders],
      defaultModel: structuredClone(config.defaultModel),
      ...(config.providerOwnership ? { providerOwnership: { ...config.providerOwnership } } : {}),
    });
  }

  /** The live registered catalog, including tools deferred from model discovery. */
  async listRuntimeTools(): Promise<IToolSchema[]> {
    await this.ensureReady();
    return this.tools.getTools();
  }

  /** Explicit tool invocation through the same executor used by model turns. */
  async invokeRuntimeTool(
    name: string,
    parameters: TToolParameters,
    context: IToolExecutionContext,
  ): Promise<IToolExecutionResult> {
    await this.ensureReady();
    const ownerPath = [
      ...buildOwnerPath(this.conversationId, this.config.executionContext),
      { type: 'tool', id: context.executionId ?? name },
    ];
    return this.executionService.invokeRuntimeTool(name, parameters, {
      ...context,
      baseEventService: this.eventService,
      eventService: bindWithOwnerPath(this.eventService, {
        ownerPath,
        ownerType: 'tool',
        ownerId: context.executionId ?? name,
      }),
      ownerPath,
      ownerType: 'tool',
      ownerId: context.executionId,
    });
  }

  /**
   * Resume a compatible journaled execution without adding input or repeating settled calls.
   * Retain restored history for the host to checkpoint or discard, including on interruption.
   */
  async resume(value: IResumeExecutionOptions): Promise<string> {
    const options = { ...value, toolResponses: structuredClone(value.toolResponses) };
    this.assertNotDestroyed();
    return this.runQueue.run(options.signal, async () => {
      await this.sideCalls.settled(options.signal);
      this.assertProviderRunnable(false, 'parkedApprovals', 'resume a parked turn');
      await this.ensureFullyInitialized();
      const result = await this.executionService.resume(this.conversationId, options, this.config);
      if (!result.success) throw result.error ?? new Error('Execution continuation failed');
      return result.response;
    });
  }

  /**
   * Restore the latest journaled tool batch without a model call or new user input.
   * The host must own the journal exclusively and settle the previous runtime first.
   */
  async resumeToolCalls(value: IResumeToolCallsOptions): Promise<IResumeToolCallsResult> {
    const options = { ...value, toolResponses: structuredClone(value.toolResponses) };
    this.assertNotDestroyed();
    return this.runQueue.run(options.signal, async () => {
      await this.sideCalls.settled(options.signal);
      this.assertProviderRunnable(false, 'parkedApprovals', 'resume a parked tool batch');
      await this.ensureFullyInitialized();
      return this.executionService.resumeToolCalls(this.conversationId, options, this.config);
    });
  }

  /**
   * Concurrency contract: a ConversationAgent instance owns ONE conversation history, so
   * concurrent `run`/`runStream` calls on the same instance are serialized on an internal queue —
   * a call issued while another is in flight waits its turn (its `signal` is honored while queued).
   * Interleaved histories are therefore impossible by construction.
   *
   * Structured output: with `options.output` set the promise resolves to the validated
   * object (typed `z.infer<S>` for a Zod schema) instead of a string. Note the structured typing
   * is visible on `ConversationAgent` directly; through the generic `IAgent` interface the return type stays
   * `Promise<string>`.
   */
  run<S extends ZodType>(input: string, options: TRunOptionsWithOutput<S>): Promise<TypeOf<S>>;
  run(input: string, options: TRunOptionsWithOutput<IJsonSchemaOutput>): Promise<unknown>;
  run(input: string, options?: IRunOptions): Promise<string>;
  async run(input: string, options: IRunOptions = {}): Promise<unknown> {
    this.assertNotDestroyed();
    return this.runQueue.run(options.signal, async () => {
      await this.sideCalls.settled(options.signal);
      this.assertProviderRunnable();
      await this.ensureFullyInitialized();
      try {
        if (options.output) {
          const spec = normalizeStructuredOutput(options.output);
          return await agentRunStructured(this.executionDeps(), input, options, spec);
        }
        return await agentRun(this.executionDeps(), input, options);
      } finally {
        this.resetEphemeralHistory();
      }
    });
  }

  /**
   * One managed turn through the shared frame, entered only here: a managed provider is refused by
   * `run()`, and a managed admission is not an option of it. Resolves the reply, or the committed
   * text of an interrupted turn, as `run()` does.
   */
  async runManagedTurn(
    input: string,
    admission: IManagedTurnAdmission,
    options: IManagedRunOptions,
  ): Promise<string> {
    this.assertNotDestroyed();
    return this.runQueue.run(options.signal, async () => {
      await this.sideCalls.settled(options.signal);
      this.assertProviderRunnable(true);
      const provider = this.aiProviders.getCurrentExecutionProviderInstance();
      if (!provider || !isManagedRunProvider(provider))
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_REQUIRED',
          'A managed turn needs a managed-run provider',
        );
      await this.ensureFullyInitialized();
      try {
        return await agentRun(this.executionDeps(), input, options, undefined, admission);
      } finally {
        this.resetEphemeralHistory();
      }
    });
  }

  /** Refuse an option or configuration a managed provider cannot honour, before a Session executes prompt hooks. */
  assertManagedRunSupported(options: IRunOptions): void {
    const provider = this.aiProviders.getCurrentExecutionProviderInstance();
    if (!provider || !isManagedRunProvider(provider)) return;
    assertManagedOptionTables(provider, options, this.config);
  }

  runStream<S extends ZodType>(
    input: string,
    options: TRunOptionsWithOutput<S>,
  ): AsyncGenerator<string, TypeOf<S>, undefined>;
  runStream(
    input: string,
    options: TRunOptionsWithOutput<IJsonSchemaOutput>,
  ): AsyncGenerator<string, unknown, undefined>;
  runStream(input: string, options?: IRunOptions): AsyncGenerator<string, string, undefined>;
  async *runStream(
    input: string,
    options: IRunOptions = {},
  ): AsyncGenerator<string, unknown, undefined> {
    this.assertNotDestroyed();
    // Serialized like run(): the queue slot is held until the stream is fully consumed
    // (return or throw), because the conversation history is being written throughout.
    const release = await this.runQueue.acquire(options.signal);
    let admitted = false;
    try {
      await this.sideCalls.settled(options.signal);
      this.assertProviderRunnable(false, 'replyStreaming', 'stream a reply');
      await this.ensureFullyInitialized();
      admitted = true;
      if (options.output) {
        const spec = normalizeStructuredOutput(options.output);
        // The validated object is the generator's return value.
        return yield* agentRunStreamStructured(this.executionDeps(), input, options, spec);
      }
      return yield* agentRunStream(this.executionDeps(), input, options);
    } finally {
      try {
        if (admitted) this.resetEphemeralHistory();
      } finally {
        release();
      }
    }
  }

  /**
   * Run-isolated mode: with `retainHistory: false` the conversation store is
   * ephemeral per run — reset after every run settles (success, abort, or error) so nothing
   * accumulates across runs. The system prompt re-applies on the next run.
   */
  private resetEphemeralHistory(): void {
    if (this.config.retainHistory === false) {
      this.clearHistory();
    }
  }

  private assertProviderRunnable(
    allowManaged = false,
    capability: TExecutionCapability = 'modelRequests',
    use = 'run a turn outside a session',
  ): void {
    const current = this.aiProviders.getCurrentProvider();
    if (
      current &&
      (current.provider !== this.config.defaultModel.provider ||
        current.model !== this.config.defaultModel.model)
    ) {
      throw new Error('Provider selection conflicts with the agent configuration');
    }
    const provider = this.aiProviders.getCurrentExecutionProviderInstance();
    if (provider && !allowManaged) requireCapability(provider, capability, use);
  }

  /** One run at a time, per instance. */
  private readonly runQueue = new RunQueue();

  /** The side calls not yet settled; the next run waits for them before it is admitted. */
  private readonly sideCalls = new SideCallLedger();

  /**
   * A provider request beside the run's own rounds, made for `purpose`. It goes through the same
   * call path a round does and is observed once, as `{ kind: 'side', purpose }`, through
   * `request.onExecutionEvent`. It uses the provider the request names, else the agent's own; a
   * managed provider is refused. It holds no turn and does not wait for one, but the next run
   * waits for it to settle, so its cost is final before the agent takes anything else on.
   */
  sideCall(purpose: string, request: ISideCallRequest): Promise<TUniversalMessage> {
    this.assertNotDestroyed();
    const provider = request.provider ?? this.aiProviders.getCurrentExecutionProviderInstance();
    if (provider === undefined) {
      return Promise.reject(new Error('A side call needs a provider and the agent has none'));
    }
    let chat: IAIProvider;
    try {
      chat = modelStepProvider(provider, 'a side call');
    } catch (error) {
      return Promise.reject(error);
    }
    return this.sideCalls.track(
      runSideCall(
        this.conversationId,
        chat,
        purpose,
        request,
        this.sideCalls.costs,
        this.config.timeout,
      ),
    );
  }

  private executionDeps(): IAgentExecutionDeps {
    return {
      conversationId: this.conversationId,
      config: this.config,
      logger: this.logger,
      getHistory: () => this.getHistory(),
      getExecutionService: () => this.executionService,
      emitAgentEvent: (t, d) => this.emitAgentEvent(t, d),
    };
  }

  override getHistory(): TUniversalMessage[] {
    return getHistory(this.conversationHistory, this.conversationId);
  }
  getFullHistory(): IHistoryEntry[] {
    return getFullHistory(this.conversationHistory, this.conversationId);
  }
  addHistoryEntry(entry: IHistoryEntry): void {
    addHistoryEntry(this.conversationHistory, this.conversationId, entry);
  }
  override clearHistory(): void {
    clearHistory(this.conversationHistory, this.conversationId);
  }
  injectMessage(
    role: 'user' | 'assistant' | 'system' | 'tool',
    content: string,
    options?: { toolCallId?: string; name?: string },
  ): void {
    injectMessage(this.conversationHistory, this.conversationId, role, content, options);
  }
  injectRawMessage(msg: TUniversalMessage): void {
    injectRawMessage(this.conversationHistory, this.conversationId, msg);
  }

  async updateTools(next: Array<IToolWithEventService>): Promise<{ version: number }> {
    return this.configManager.updateTools(next);
  }
  async updateConfiguration(patch: Partial<IAgentConfig>): Promise<{ version: number }> {
    return this.configManager.updateConfiguration(patch);
  }
  async getConfiguration(): Promise<IConfigurationSnapshot> {
    return this.configManager.getConfiguration();
  }
  setModel(mc: IModelConfig): void {
    this.assertProviderSelectionMutable();
    this.configManager.setModel(mc);
  }
  getModel(): IModelConfig {
    return this.configManager.getModel();
  }

  /**
   * Live system-prompt update (SSOT). Updates the agent's `config.systemMessage` and the active
   * conversation store's single head system message, so the next provider request carries the
   * change. This is the propagation path for a session's persona, self-verification toggle, and
   * AGENTS.md/CLAUDE.md staleness refresh. See agent-core SPEC → System Prompt (single source of
   * truth).
   */
  updateSystemPrompt(content: string): void {
    this.configManager.setSystemMessage(content);
    this.conversationHistory.getConversationStore(this.conversationId).setSystemPrompt(content);
  }

  /** Current live system prompt. */
  getSystemPrompt(): string | undefined {
    return this.configManager.getSystemMessage();
  }
  registerTool(tool: AbstractTool): void {
    this.configManager.registerTool(tool, this.tools);
  }
  unregisterTool(toolName: string): void {
    this.tools.removeTool(toolName);
  }
  /** The tool schemas the model is offered at the next request — resident plus loaded. */
  getOfferedToolSchemas(): IToolSchema[] {
    return this.tools.getOfferedTools();
  }
  getConfig(): IAgentConfig {
    const config = this.getExecutionConfig();
    return {
      ...config,
      aiProviders: config.aiProviders.map((provider) =>
        modelStepProvider(provider, 'read the configuration as chat providers'),
      ),
    };
  }

  /** Read the configuration without narrowing the registered provider contracts. */
  getExecutionConfig(): TAgentExecutionConfig {
    return {
      ...this.config,
      aiProviders: [...this.config.aiProviders],
      defaultModel: structuredClone(this.config.defaultModel),
      ...(this.config.providerOwnership
        ? { providerOwnership: { ...this.config.providerOwnership } }
        : {}),
    };
  }

  swapDefaultProvider(
    newProvider: TExecutionProvider,
    model: string,
    options: IProviderRegistrationOptions = {},
  ): void {
    this.assertProviderSelectionMutable();
    this.aiProviders.addProvider(newProvider.name, newProvider, options);
    this.config = {
      ...this.config,
      aiProviders: Object.values(this.aiProviders.getExecutionProviders()),
      providerOwnership: {
        ...this.config.providerOwnership,
        [newProvider.name]: options.ownership ?? 'owned',
      },
    };
    this.configManager.setModel({ provider: newProvider.name, model });
  }

  private assertProviderSelectionMutable(): void {
    if (this.runQueue.isBusy) {
      throw new Error('Cannot change the provider or model while a run is queued or active');
    }
  }

  getStats(): ReturnType<typeof buildAgentStats> {
    return buildAgentStats({
      name: this.name,
      version: this.version,
      conversationId: this.conversationId,
      startTime: this.startTime,
      isFullyInitialized: this.isFullyInitialized,
      aiProviders: this.aiProviders,
      tools: this.tools,
      getPluginNames: () => this.getPluginNames(),
      getModuleNames: () => this.getModuleNames(),
      getHistory: () => this.getHistory(),
    });
  }

  /**
   * Best-effort disposal: never rejects for cleanup failures, so
   * `void agent.destroy()` is safe to fire-and-forget. Every cleanup step runs even if an
   * earlier one fails; failures are logged and returned in `errors` for callers that want a
   * hard signal.
   */
  async destroy(): Promise<IDestroyResult> {
    // Idempotent terminal operation — new runs are rejected from this point,
    // and in-flight/queued runs settle before disposal begins (queue tail await).
    if (this.destroyed) return { errors: [] };
    this.destroyed = true;
    await this.runQueue.drained;
    return destroyAgent({
      name: this.name,
      isFullyInitialized: this.isFullyInitialized,
      moduleRegistry: this.moduleRegistry,
      eventEmitter: this.eventEmitter,
      executionService: this.executionService,
      // The disposal chain never reached these two, so a destroyed agent kept its tool
      // registry and provider map and still accepted `registerTool`.
      tools: this.tools,
      aiProviders: this.aiProviders,
      logger: this.logger,
      resetState: () => {
        this.isFullyInitialized = false;
        this.initializationPromise = undefined as Promise<void> | undefined;
      },
    });
  }

  /** A destroyed agent never revives — reject before touching the run queue. */
  private assertNotDestroyed(): void {
    if (this.destroyed) {
      throw new Error(
        `[LIFECYCLE] Agent "${this.name}" has been destroyed — create a new instance`,
      );
    }
  }

  protected override async initialize(): Promise<void> {
    await this.ensureFullyInitialized();
  }

  private async ensureFullyInitialized(): Promise<void> {
    this.assertNotDestroyed();
    if (this.isFullyInitialized) return;
    if (!this.initializationPromise) {
      // A failed init must not be cached — clear so a later call can retry.
      this.initializationPromise = this.doAsyncInit().catch((error: unknown) => {
        this.initializationPromise = undefined;
        throw error;
      });
    }
    await this.initializationPromise;
  }

  private doAsyncInit(): Promise<void> {
    return performDoAsyncInit({
      ctx: {
        config: this.config,
        aiProviders: this.aiProviders,
        tools: this.tools,
        agentFactory: this.agentFactory,
        conversationHistory: this.conversationHistory,
        moduleRegistry: this.moduleRegistry,
        eventEmitter: this.eventEmitter,
        eventService: this.eventService,
        logger: this.logger,
      },
      setExecutionService: (svc) => {
        this.executionService = svc;
      },
      setFullyInitialized: (v) => {
        this.isFullyInitialized = v;
      },
    });
  }

  private emitAgentEvent(eventType: string, data: Omit<IAgentEventData, 'timestamp'>): void {
    emitAgentEvent(
      this.agentEventService,
      this.conversationId,
      this.config.executionContext,
      eventType,
      data,
    );
  }
}
