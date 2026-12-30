import {
  AbstractAIProvider,
  createModelEffortOutcome,
  resolveModelEffort,
  traceHeadersFor,
} from '@robota-sdk/agent-core';
import type {
  IChatOptions,
  IExecutor,
  ILogger,
  IProviderModelEffortTable,
  TStatedModels,
} from '@robota-sdk/agent-core';

interface IClientOptions {
  defaultModel?: string;
  executor?: IExecutor;
  models?: TStatedModels;
}

/** The base URL a client sends to; undefined when it cannot be read (a test double). */
export function readClientBaseUrl(client: object | undefined): string | undefined {
  const baseURL: unknown = (client as { baseURL?: unknown } | undefined)?.baseURL;
  return typeof baseURL === 'string' && baseURL.length > 0 ? baseURL : undefined;
}

/** Resolves an effort request against the table the caller's endpoint supports, or against none. */
export function resolveClientEffortOptions(
  options: IChatOptions | undefined,
  defaultModel: string | undefined,
  table: IProviderModelEffortTable | undefined,
): IChatOptions | undefined {
  if (options?.effort === undefined || options.effortResolution !== undefined) return options;
  const model = options.model ?? defaultModel;
  if (model === undefined) return options;
  return {
    ...options,
    effortResolution: resolveModelEffort(table, model, options.effort),
  };
}

/**
 * Shared lifecycle and request preparation for SDK clients. Vendor adapters still own the
 * endpoint checks, projection profile, control identifiers, model tables and wire payload.
 */
export abstract class AbstractClientProvider<
  TOptions extends IClientOptions,
> extends AbstractAIProvider {
  protected abstract readonly client?: object;
  protected readonly options: TOptions;

  protected constructor(options: TOptions, logger?: ILogger) {
    super(logger, options.models);
    this.options = options;
    this.executor = options.executor;
  }

  /** A caller can share an injected executor across providers. Only its owner may close it. */
  override async dispose(): Promise<void> {}

  /** A gateway is identifiable by its SDK client's effective URL. An executor sends elsewhere. */
  protected effectiveBaseUrl(): string | undefined {
    return this.executor ? undefined : readClientBaseUrl(this.client);
  }

  canPropagateTraceContext(): boolean {
    return this.effectiveBaseUrl() !== undefined;
  }

  protected traceRequestHeaders(
    options: IChatOptions | undefined,
  ): Readonly<Record<string, string>> {
    if (!this.canPropagateTraceContext()) return {};
    return traceHeadersFor(this.effectiveBaseUrl(), options?.outboundTraceContext);
  }

  /** Leave the caller's options untouched. Omit tools when the projection quarantined every schema. */
  protected projectChatOptions(options: IChatOptions | undefined): IChatOptions | undefined {
    if (!options?.tools) return options;
    const projected = this.projectTools(
      options.tools,
      options.model ?? this.options.defaultModel ?? '',
    );
    return { ...options, tools: projected?.length ? projected : undefined };
  }

  protected resolveEffortOptions(options: IChatOptions | undefined): IChatOptions | undefined {
    if (options?.effort === undefined || options.effortResolution !== undefined) return options;
    return resolveClientEffortOptions(options, this.options.defaultModel, this.effortTable?.());
  }

  protected publishModelEffortOutcome(
    controlId: string,
    options: IChatOptions | undefined,
    opaqueReason?: string,
  ): void {
    const resolution = options?.effortResolution;
    const observer = options?.onModelEffortOutcome;
    if (resolution === undefined || observer === undefined) return;

    const nativeControl =
      opaqueReason !== undefined
        ? { state: 'omitted' as const, reason: opaqueReason }
        : resolution.effective !== null && resolution.disposition !== 'model-default'
          ? { state: 'sent' as const, id: controlId }
          : {
              state: 'omitted' as const,
              reason:
                resolution.disposition === 'model-default'
                  ? 'provider-default-selection'
                  : 'model-effort-not-applied',
            };
    const providerDispatch =
      opaqueReason !== undefined
        ? { state: 'not-dispatched' as const, reason: opaqueReason }
        : { state: 'sent' as const };
    try {
      observer(createModelEffortOutcome(resolution, { nativeControl, providerDispatch }));
    } catch (error) {
      this.logger.warn('Model-effort outcome observer failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
