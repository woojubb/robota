/**
 * A provider that answers on the next model of an ordered chain when the one it is on fails in a way
 * another model could serve.
 *
 * It sits in front of the one provider a session holds, so the round loop and everything that reads
 * "the" provider stay as they are. It receives the provider-neutral messages the loop already
 * converted and hands them on unchanged; turning history into provider messages is not its job.
 *
 * A run stays on the model that accepted it: the rounds already committed stay, later rounds of the
 * same run go straight to that model, and the next run starts on the primary again.
 */

import {
  classifyProviderFailure,
  ExecutionCapabilityError,
  resolveContextWindow,
} from '@robota-sdk/agent-core';

import { runWithRoleFallback } from './role-model-routing.js';

import type {
  IAIProvider,
  IChatOptions,
  IModelFallbackNotice,
  IModelLimits,
  IModelPrice,
  IModelRef,
  IProviderRequest,
  IRawProviderResponse,
  TProviderFailureReason,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

/** One model a request may move to, and how to reach it. */
export interface IFallbackModelTarget {
  /** The provider (vendor) and model this entry answers on. */
  ref: IModelRef;
  /** Settings profile used to construct this target, when it has one. */
  profile?: string;
  /** Build the provider for this entry. A throw means it cannot be reached, and the chain moves on. */
  create: () => IAIProvider;
  /** Optional host resolution for credentials held outside settings. */
  createAsync?: () => Promise<IAIProvider>;
}

export interface IFallbackProviderOptions {
  /** Told once per entry that could not be built. */
  onUnreachable?: (target: IFallbackModelTarget, error: unknown) => void;
  /** Told of every move, beside the request's own `onModelFallback`; for a host with no turn view. */
  onFallback?: (notice: IModelFallbackNotice) => void;
  /**
   * The chain as the user wrote it, kept so a host that swaps the primary can read it again for the
   * new one rather than drop it.
   */
  entries?: readonly string[];
}

/** How many runs remember the model they moved to. Older runs have long finished. */
const REMEMBERED_RUNS = 64;

class UnreachableFallbackError extends Error {
  constructor(
    readonly target: IFallbackModelTarget,
    cause: unknown,
  ) {
    super(`Fallback model ${target.ref.model} (${target.ref.provider}) could not be reached`, {
      cause,
    });
    this.name = 'UnreachableFallbackError';
  }
}

/** A candidate the request was not sent to because its declared window cannot hold the request. */
class PassedOverFallbackError extends Error {
  constructor(readonly ref: IModelRef) {
    super(
      `Fallback model ${ref.model} (${ref.provider}) was passed over: it does not declare a context window at least as large as the requested model's`,
    );
    this.name = 'PassedOverFallbackError';
  }
}

type TBuilt = { provider: IAIProvider } | { error: unknown };

export class FallbackProvider implements IAIProvider {
  readonly name: string;
  readonly version: string;
  private readonly built = new Map<number, Promise<TBuilt>>();
  /** Chain position each recent run moved to; a run not listed is on the primary. */
  private readonly runPositions = new Map<string, number>();
  /** The instance of each chain position whose provider has been awaited, so a fact can be read synchronously. */
  private readonly resolved = new Map<number, IAIProvider>();

  capabilityTable?: IAIProvider['capabilityTable'];
  effortTable?: IAIProvider['effortTable'];
  endpointIsVendorDefault?: IAIProvider['endpointIsVendorDefault'];
  canPropagateTraceContext?: IAIProvider['canPropagateTraceContext'];
  getCapabilities?: IAIProvider['getCapabilities'];

  constructor(
    private readonly primary: IAIProvider,
    private readonly fallbacks: readonly IFallbackModelTarget[],
    private readonly options: IFallbackProviderOptions = {},
  ) {
    this.name = primary.name;
    this.version = primary.version;
    // What the loop asks of "the provider" is asked of the primary: its capabilities decide how the
    // request is assembled, and the request is assembled once. Only present when the primary has it,
    // because an absent method and one that answers nothing mean different things to the loop.
    if (primary.capabilityTable) this.capabilityTable = () => primary.capabilityTable?.();
    if (primary.effortTable) this.effortTable = () => primary.effortTable?.();
    if (primary.endpointIsVendorDefault) {
      this.endpointIsVendorDefault = () => primary.endpointIsVendorDefault?.() ?? false;
    }
    if (primary.canPropagateTraceContext) {
      this.canPropagateTraceContext = () => primary.canPropagateTraceContext?.() ?? false;
    }
    if (primary.getCapabilities) this.getCapabilities = () => primary.getCapabilities!();
    // A session wires its server-tool log onto the provider it holds. Server tools run only on the
    // primary, the one model that is sent native tools, so the hook belongs there.
    if ('onServerToolUse' in primary) {
      Object.defineProperty(this, 'onServerToolUse', {
        enumerable: true,
        get: () => (primary as { onServerToolUse?: unknown }).onServerToolUse,
        set: (hook: unknown) => {
          (primary as { onServerToolUse?: unknown }).onServerToolUse = hook;
        },
      });
    }
  }

  /** The models a request may move to, in order. */
  get chain(): readonly IModelRef[] {
    return this.fallbacks.map((target) => target.ref);
  }

  /** The options this chain was built with, to build the same chain over another primary. */
  get chainOptions(): Readonly<IFallbackProviderOptions> {
    return this.options;
  }

  resolveModelRoute(model: string, executionId?: string): IModelRef {
    return this.refAt(this.startPosition(executionId), model);
  }

  /** The limits the model serving this run's route states: the primary's for a call with no run. */
  modelLimits(model: string, executionId?: string): IModelLimits | undefined {
    return this.statedByServing(model, executionId, (provider, served) =>
      provider.modelLimits?.(served, executionId),
    );
  }

  /** The price the model serving this run's route states: the primary's for a call with no run. */
  modelPrice(model: string, executionId?: string): IModelPrice | undefined {
    return this.statedByServing(model, executionId, (provider, served) =>
      provider.modelPrice?.(served, executionId),
    );
  }

  async chat(
    messages: TUniversalMessage[],
    options: IChatOptions = {},
  ): Promise<TUniversalMessage> {
    const model = options.model;
    if (model === undefined || this.fallbacks.length === 0) {
      return this.primary.chat(messages, delegatedOptions(options));
    }
    const { executionId, signal } = options;
    const positions = this.candidatePositions(options);
    const refs = positions.map((position) => this.refAt(position, model));
    const positionOf = new Map(refs.map((ref, index) => [ref, positions[index]!]));

    let streamed = false;
    const onTextDelta = options.onTextDelta;
    const watched: IChatOptions = {
      ...options,
      ...(onTextDelta && {
        onTextDelta: (delta: string) => {
          if (delta.length > 0) streamed = true;
          onTextDelta(delta);
        },
      }),
    };

    let failed: { ref: IModelRef; error: unknown; reason: TProviderFailureReason } | undefined;
    const run = async (ref: IModelRef): Promise<TUniversalMessage> => {
      const position = positionOf.get(ref)!;
      const provider = await this.providerAt(position);
      if (position > 0 && options.preserveContextWindow === true) {
        if (!this.keepsContextWindow(model, ref.model, provider)) {
          throw new PassedOverFallbackError(ref);
        }
      }
      if (failed !== undefined) {
        const notice = { from: failed.ref, to: ref, reason: failed.reason };
        options.onModelFallback?.(notice);
        this.options.onFallback?.(notice);
      }
      try {
        const response = await provider.chat(
          messages,
          position === 0 ? delegatedOptions(watched) : this.fallbackOptions(watched, ref, provider),
        );
        this.remember(executionId, position);
        return response;
      } catch (error) {
        failed = { ref, error, reason: classifyProviderFailure(error, signal).reason };
        throw error;
      }
    };
    // Output already shown cannot be withdrawn, so a failure after it stands.
    const shouldRetry = (error: unknown): boolean =>
      !(error instanceof ExecutionCapabilityError) &&
      (error instanceof UnreachableFallbackError ||
        error instanceof PassedOverFallbackError ||
        (!streamed && classifyProviderFailure(error, signal).switchable));

    try {
      return await runWithRoleFallback(refs, run, shouldRetry);
    } catch (error) {
      // An entry that could not be built says nothing about the request; the last real failure does.
      if (
        (error instanceof UnreachableFallbackError || error instanceof PassedOverFallbackError) &&
        failed !== undefined
      ) {
        throw failed.error;
      }
      throw error;
    }
  }

  generateResponse(payload: IProviderRequest): Promise<IRawProviderResponse> {
    return this.primary.generateResponse(payload);
  }

  supportsTools(): boolean {
    return this.primary.supportsTools();
  }

  validateConfig(): boolean {
    return this.primary.validateConfig();
  }

  async dispose(): Promise<void> {
    await this.primary.dispose?.();
    for (const pending of this.built.values()) {
      const built = await pending;
      if ('provider' in built) await built.provider.dispose?.();
    }
  }

  async close(): Promise<void> {
    await this.primary.close?.();
    for (const pending of this.built.values()) {
      const built = await pending;
      if ('provider' in built) await built.provider.close?.();
    }
  }

  private startPosition(executionId: string | undefined): number {
    if (executionId === undefined) return 0;
    return this.runPositions.get(executionId) ?? 0;
  }

  private refAt(position: number, model: string): IModelRef {
    if (position === 0) return { provider: this.primary.name, model };
    const { provider, model: fallbackModel } = this.fallbacks[position - 1]!.ref;
    return { provider, model: fallbackModel };
  }

  /** The chain positions this request may use: from where its run stands to the end of the chain. */
  private candidatePositions(options: IChatOptions): number[] {
    const positions: number[] = [];
    for (
      let position = this.startPosition(options.executionId);
      position <= this.fallbacks.length;
      position++
    ) {
      positions.push(position);
    }
    return positions;
  }

  /**
   * Only a window known to be at least as large counts; an unknown one on either side proves
   * nothing. The requested model's is what the primary states for it, the candidate's what the
   * candidate states for its own model.
   */
  private keepsContextWindow(requested: string, candidate: string, provider: IAIProvider): boolean {
    const candidateWindow = resolveContextWindow(undefined, provider, candidate);
    const requestedWindow = resolveContextWindow(undefined, this.primary, requested);
    if (candidateWindow === undefined || requestedWindow === undefined) return false;
    return candidateWindow >= requestedWindow;
  }

  /** Asks the instance serving this run's route, with the model it serves; undefined when it is not built yet. */
  private statedByServing<T>(
    model: string,
    executionId: string | undefined,
    ask: (provider: IAIProvider, served: string) => T | undefined,
  ): T | undefined {
    const position = this.startPosition(executionId);
    if (position === 0) return ask(this.primary, model);
    const instance = this.resolved.get(position);
    if (instance === undefined) return undefined;
    return ask(instance, this.refAt(position, model).model);
  }

  private async providerAt(position: number): Promise<IAIProvider> {
    if (position === 0) return this.primary;
    const target = this.fallbacks[position - 1]!;
    let built = this.built.get(position);
    if (built === undefined) {
      built = (async (): Promise<TBuilt> => {
        try {
          return {
            provider:
              target.createAsync === undefined ? target.create() : await target.createAsync(),
          };
        } catch (error) {
          this.options.onUnreachable?.(target, error);
          return { error };
        }
      })();
      this.built.set(position, built);
    }
    const result = await built;
    if ('error' in result) {
      if (result.error instanceof ExecutionCapabilityError) throw result.error;
      throw new UnreachableFallbackError(target, result.error);
    }
    this.resolved.set(position, result.provider);
    return result.provider;
  }

  private remember(executionId: string | undefined, position: number): void {
    if (executionId === undefined) return;
    this.runPositions.delete(executionId);
    if (position === 0) return;
    this.runPositions.set(executionId, position);
    if (this.runPositions.size > REMEMBERED_RUNS) {
      const oldest = this.runPositions.keys().next().value;
      if (oldest !== undefined) this.runPositions.delete(oldest);
    }
  }

  /**
   * The request for another model: the same conversation, tools and settings, on that model. What
   * belongs to the primary's vendor stays behind — a hosted tool it was required to offer, its vendor
   * option blocks and an effort resolution made against its table — and a trace context goes only
   * where it can be carried. A hosted tool the request WITHHELD stays withheld: the next model must
   * not offer what the caller refused.
   */
  private fallbackOptions(
    options: IChatOptions,
    ref: IModelRef,
    provider: IAIProvider,
  ): IChatOptions {
    const {
      nativeWebTools,
      openai: _openai,
      anthropic: _anthropic,
      google: _google,
      effortResolution: _effortResolution,
      outboundTraceContext,
      ...neutral
    } = delegatedOptions(options);
    const withheld = withheldHostedTools(nativeWebTools);
    return {
      ...neutral,
      model: ref.model,
      ...(withheld !== undefined && { nativeWebTools: withheld }),
      ...(outboundTraceContext !== undefined &&
        provider.canPropagateTraceContext?.() === true && { outboundTraceContext }),
    };
  }
}

/** Only the `false` entries of a hosted-tool request, or undefined when there are none. */
function withheldHostedTools(
  request: IChatOptions['nativeWebTools'],
): IChatOptions['nativeWebTools'] {
  const withheld = {
    ...(request?.webSearch === false && { webSearch: false }),
    ...(request?.webFetch === false && { webFetch: false }),
  };
  return Object.keys(withheld).length > 0 ? withheld : undefined;
}

/** Options for the provider behind this one: what only this decorator reads stays here. */
function delegatedOptions(options: IChatOptions): IChatOptions {
  const {
    onModelFallback: _onModelFallback,
    preserveContextWindow: _preserveContextWindow,
    ...rest
  } = options;
  return rest;
}
