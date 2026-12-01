import {
  AbstractPlugin,
  type IPluginExecutionContext,
  type IPluginExecutionRefusal,
  type TPluginProviderCallCost,
  type IPluginExecutionResult,
  PluginCategory,
  PluginPriority,
  PluginError,
  calculateModelCost,
  createLogger,
  type ILogger,
} from '@robota-sdk/agent-core';

import {
  defaultCostCalculator,
  estimateTokensFromMessages,
  checkTokenBucket,
  checkSlidingWindow,
  checkFixedWindow,
} from './limits-helpers';
import { validateLimitsOptions } from './validation';

import type {
  TLimitsStrategy,
  ILimitsPluginOptions,
  TPluginLimitsStatusData,
  ILimitWindow,
  ITokenBucket,
} from './types';

const DEFAULT_MAX_TOKENS = 100000;
const DEFAULT_MAX_REQUESTS = 1000;
const DEFAULT_TIME_WINDOW_MS = 3600000;
const DEFAULT_MAX_COST = 10.0;
const DEFAULT_TOKEN_COST_PER_1000 = 0.002;
const DEFAULT_REFILL_RATE = 100;
const DEFAULT_BUCKET_SIZE = 10000;

export type { TLimitsStrategy, ILimitsPluginOptions, TPluginLimitsStatusData };

export interface ILimitsPluginExecutionContext extends IPluginExecutionContext {
  config?: { model?: string; maxTokens?: number; temperature?: number };
  conversationId?: string;
}

export interface ILimitsPluginExecutionResult {
  tokensUsed?: number;
  cost?: number;
  success?: boolean;
  [key: string]: string | number | boolean | undefined;
}

/**
 * Enforces rate limiting on token usage, request frequency, and cost.
 * @extends AbstractPlugin
 */
export class LimitsPlugin extends AbstractPlugin<ILimitsPluginOptions> {
  name = 'LimitsPlugin';
  version = '1.0.0';
  private pluginOptions: Required<ILimitsPluginOptions>;
  private logger: ILogger;
  private windows = new Map<string, ILimitWindow>();
  private buckets = new Map<string, ITokenBucket>();
  /** Known per-request charges and estimates, accumulated by session ID without a time window. */
  private runCosts = new Map<string, number>();

  constructor(options: ILimitsPluginOptions) {
    super();
    this.enabled = options.enabled ?? true;
    this.logger = createLogger('LimitsPlugin');
    validateLimitsOptions(options, this.name, this.logger);
    this.pluginOptions = {
      enabled: options.enabled ?? true,
      strategy: options.strategy,
      maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      maxRequests: options.maxRequests ?? DEFAULT_MAX_REQUESTS,
      timeWindow: options.timeWindow ?? DEFAULT_TIME_WINDOW_MS,
      maxCost: options.maxCost ?? DEFAULT_MAX_COST,
      // No per-run cap unless configured: +Infinity is never exceeded (feature opt-in).
      maxRunCost: options.maxRunCost ?? Number.POSITIVE_INFINITY,
      tokenCostPer1000: options.tokenCostPer1000 ?? DEFAULT_TOKEN_COST_PER_1000,
      refillRate: options.refillRate ?? DEFAULT_REFILL_RATE,
      bucketSize: options.bucketSize ?? DEFAULT_BUCKET_SIZE,
      costCalculator:
        options.costCalculator ??
        ((tokens: number, model: string) =>
          defaultCostCalculator(tokens, model, this.pluginOptions.tokenCostPer1000)),
      category: options.category ?? PluginCategory.LIMITS,
      priority: options.priority ?? PluginPriority.NORMAL,
      moduleEvents: options.moduleEvents ?? [],
      subscribeToAllModuleEvents: options.subscribeToAllModuleEvents ?? false,
    };
  }

  override checkExecutionAdmission(
    context: IPluginExecutionContext,
  ): IPluginExecutionRefusal | void {
    const error = this.runBudgetRefusal(context);
    if (error) return { error };
  }

  override async afterProviderCallCost(
    context: IPluginExecutionContext,
    cost: TPluginProviderCallCost,
  ): Promise<void> {
    if (cost.status !== 'unknown') this.addRunCost(context, cost.costUsd);
  }

  override async beforeExecution(context: IPluginExecutionContext): Promise<void> {
    const refusal = this.runBudgetRefusal(context);
    if (refusal) throw refusal;
    if (this.pluginOptions.strategy === 'none') return;
    const key = this.getKey(context);
    const now = Date.now();
    const est = estimateTokensFromMessages(context.messages ?? []);
    const estCost = this.pluginOptions.costCalculator(est, this.resolveModelName(context));

    switch (this.pluginOptions.strategy) {
      case 'token-bucket':
        checkTokenBucket(this.getBucket(key), now, est, estCost, this.pluginOptions, this.name);
        break;
      case 'sliding-window':
        checkSlidingWindow(this.getWindow(key), now, est, estCost, this.pluginOptions, this.name);
        break;
      case 'fixed-window':
        checkFixedWindow(this.getWindow(key), now, est, estCost, this.pluginOptions, this.name);
        break;
    }
  }

  override async afterExecution(
    context: IPluginExecutionContext,
    result: IPluginExecutionResult,
  ): Promise<void> {
    // Preserve the lifecycle API for hosts that supply one call's usage themselves.
    this.accrueRunCost(context, result);
    if (this.pluginOptions.strategy === 'none') return;
    const key = this.getKey(context);
    const tokensUsed = result?.tokensUsed || 0;
    const cost = this.pluginOptions.costCalculator(tokensUsed, this.resolveModelName(context));
    switch (this.pluginOptions.strategy) {
      case 'token-bucket':
        this.getBucket(key).cost += cost;
        break;
      case 'sliding-window':
      case 'fixed-window': {
        const w = this.getWindow(key);
        w.tokens += tokensUsed;
        w.cost += cost;
        break;
      }
    }
  }

  private getBucket(key: string): ITokenBucket {
    if (!this.buckets.has(key))
      this.buckets.set(key, {
        tokens: this.pluginOptions.bucketSize,
        lastRefill: Date.now(),
        requests: 0,
        cost: 0,
        windowStart: Date.now(),
      });
    return this.buckets.get(key)!;
  }

  private getWindow(key: string): ILimitWindow {
    if (!this.windows.has(key))
      this.windows.set(key, { count: 0, tokens: 0, cost: 0, windowStart: Date.now() });
    return this.windows.get(key)!;
  }

  private getKey(context: ILimitsPluginExecutionContext): string {
    return context.userId || context.sessionId || context.executionId || 'default';
  }

  /**
   * The run key is the interactive session (`sessionId`) — NOT `userId`, which groups the
   * time-windows. A "run" is one session; its cumulative budget spans every turn until `resetLimits`.
   */
  private getRunKey(context: ILimitsPluginExecutionContext): string {
    return context.sessionId || context.executionId || 'default';
  }

  /**
   * Halt (throw) when the run's already-accrued cumulative cost has reached the per-run
   * budget cap — blocking the next turn. No-op when the cap is unset (+Infinity).
   */
  private runBudgetRefusal(context: ILimitsPluginExecutionContext): PluginError | undefined {
    if (!this.enabled || !Number.isFinite(this.pluginOptions.maxRunCost)) return undefined;
    const runKey = this.getRunKey(context);
    const accrued = this.runCosts.get(runKey) ?? 0;
    if (accrued >= this.pluginOptions.maxRunCost) {
      return new PluginError(
        `Per-run budget exhausted. Run: ${runKey}, spent: $${accrued.toFixed(4)}, max: $${this.pluginOptions.maxRunCost}`,
        this.name,
        { runKey, accrued, maxRunCost: this.pluginOptions.maxRunCost },
      );
    }
    return undefined;
  }

  private accrueRunCost(
    context: ILimitsPluginExecutionContext,
    result: IPluginExecutionResult,
  ): void {
    if (!Number.isFinite(this.pluginOptions.maxRunCost)) return;
    const usage = result.usage;
    if (!usage) return;
    const exact = calculateModelCost(
      this.resolveModelName(context),
      usage.promptTokens ?? 0,
      usage.completionTokens ?? 0,
    );
    if (exact !== undefined) this.addRunCost(context, exact);
  }

  private addRunCost(context: IPluginExecutionContext, costUsd: number): void {
    if (!this.enabled || !Number.isFinite(this.pluginOptions.maxRunCost) ||
        !Number.isFinite(costUsd) || costUsd < 0) return;
    const runKey = this.getRunKey(context);
    const before = this.runCosts.get(runKey) ?? 0;
    const after = before + costUsd;
    this.runCosts.set(runKey, after);
    if (before < this.pluginOptions.maxRunCost && after >= this.pluginOptions.maxRunCost) {
      this.logger.warn?.(
        `[LimitsPlugin] Per-run budget reached for ${runKey}: $${after.toFixed(4)} of $${this.pluginOptions.maxRunCost}`,
      );
    }
  }

  private resolveModelName(context: IPluginExecutionContext): string {
    const m = context.config?.model;
    return typeof m === 'string' && m.length > 0 ? m : 'unknown';
  }

  getLimitsStatus(key?: string): TPluginLimitsStatusData {
    if (key) {
      const bucket = this.buckets.get(key);
      const window = this.windows.get(key);
      return {
        strategy: this.pluginOptions.strategy,
        key,
        bucket: bucket
          ? {
              availableTokens: Math.floor(bucket.tokens),
              requests: bucket.requests,
              cost: bucket.cost,
            }
          : null,
        window: window
          ? {
              count: window.count,
              tokens: window.tokens,
              cost: window.cost,
              windowStart: window.windowStart,
            }
          : null,
        // The run's cumulative budget spend (USD) for this key, and its cap.
        runCost: this.runCosts.get(key) ?? 0,
        maxRunCost: Number.isFinite(this.pluginOptions.maxRunCost)
          ? this.pluginOptions.maxRunCost
          : null,
      };
    }
    return {
      strategy: this.pluginOptions.strategy,
      totalKeys: this.buckets.size + this.windows.size,
      bucketKeys: Array.from(this.buckets.keys()),
      windowKeys: Array.from(this.windows.keys()),
    };
  }

  resetLimits(key?: string): void {
    if (key) {
      this.buckets.delete(key);
      this.windows.delete(key);
      // Run-start reset — clear the run's cumulative budget so a new run starts at $0.
      // The run budget is keyed by the RUN key (`getRunKey` = sessionId), which differs from the
      // window key (`getKey` = userId||sessionId) when a userId is set. Callers resetting the run
      // budget MUST pass the sessionId, not a userId-derived window key, or the run cost won't clear.
      this.runCosts.delete(key);
    } else {
      this.buckets.clear();
      this.windows.clear();
      this.runCosts.clear();
    }
  }

  /** The run's accrued cumulative cost (USD) so far, 0 if none/unknown. */
  getRunCost(key: string): number {
    return this.runCosts.get(key) ?? 0;
  }
}
