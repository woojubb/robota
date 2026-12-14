/**
 * The pending costs of the calls an owner started. The owner waits on it before it takes anything
 * else on, so a charge that settles late is never missed by what comes next.
 */
export class ProviderCallJoin {
  private readonly outstanding = new Set<Promise<void>>();
  private failure: { readonly error: unknown } | undefined;

  /** Nothing is outstanding and no failure is waiting to be thrown. */
  get idle(): boolean {
    return this.outstanding.size === 0 && this.failure === undefined;
  }

  /** Hold `settled` until it ends; a failure is kept for the next {@link wait}. */
  track(settled: Promise<void>): void {
    const entry = settled.then(
      () => undefined,
      (error: unknown) => {
        this.failure ??= { error };
      },
    );
    this.outstanding.add(entry);
    void entry.then(() => this.outstanding.delete(entry));
  }

  /** Resolve once every tracked call's cost is final; the first recorded failure is thrown. */
  async wait(): Promise<void> {
    while (this.outstanding.size > 0) await Promise.all([...this.outstanding]);
    const failure = this.failure;
    this.failure = undefined;
    if (failure !== undefined) throw failure.error;
  }
}
