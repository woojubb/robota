/** A read can move between providers, but never across capabilities. The host
 * chooses eligible suppliers and owns credentials, accounting and network I/O. */
export interface ILookupProvider<T> {
  id: string;
  capability: 'observation' | 'forecast' | 'search';
  run(signal: AbortSignal): Promise<T>;
  /** Zero removes a source, including from fallback. */
  weight?: number;
}

export interface ILookupOptions<T> {
  capability: ILookupProvider<T>['capability'];
  signal: AbortSignal;
  strategy?: 'ordered' | 'weighted';
  /** A host-supplied cohort fraction in [0, 1) can keep routing stable across requests. */
  sample?: number;
  maxAttempts?: number;
  /** An admission refusal stops routing before the provider can see the request. */
  beforeAttempt?(): Promise<void>;
  accept?(value: T): boolean;
  /** Host only. Never forward the provider's error message to the caller. */
  onFailure?(id: string, error: unknown): void;
}

export class LookupUnavailableError extends Error {
  constructor() {
    super('Lookup unavailable');
    this.name = 'LookupUnavailableError';
  }
}

/** Weight only the first choice. Further attempts follow the host's preference order. */
export async function routeLookup<T>(
  providers: readonly ILookupProvider<T>[],
  options: ILookupOptions<T>,
): Promise<T> {
  const { signal, capability, strategy = 'ordered', maxAttempts = providers.length } = options;
  signal.throwIfAborted();
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new LookupUnavailableError();
  const seen = new Set<string>();
  const choices = providers.filter(({ id, capability: kind, weight = 1 }) => {
    if (kind !== capability || !id || seen.has(id) || !Number.isFinite(weight) || weight <= 0)
      return false;
    seen.add(id);
    return true;
  });
  if (strategy === 'weighted') {
    const sample = options.sample ?? Math.random();
    const total = choices.reduce((sum, p) => sum + (p.weight ?? 1), 0);
    if (!(sample >= 0 && sample < 1) || !Number.isFinite(total)) throw new LookupUnavailableError();
    let point = sample * total;
    const index = choices.findIndex((p) => (point -= p.weight ?? 1) < 0);
    if (index > 0) choices.unshift(...choices.splice(index, 1));
  }
  for (const provider of choices.slice(0, maxAttempts)) {
    signal.throwIfAborted();
    if (options.beforeAttempt) {
      await options.beforeAttempt();
      signal.throwIfAborted();
    }
    let result: T;
    try {
      result = await provider.run(signal);
    } catch (error) {
      signal.throwIfAborted();
      options.onFailure?.(provider.id, error);
      continue;
    }
    signal.throwIfAborted();
    if (!options.accept || options.accept(result)) return result;
  }
  signal.throwIfAborted();
  throw new LookupUnavailableError();
}
