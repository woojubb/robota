/** Hands a hook nobody awaits to its owner. */
export type TTrackBackgroundHook = (hook: Promise<unknown>) => void;

/**
 * The one owner of the hooks a session fires without awaiting them.
 *
 * An informational hook never holds the turn that fires it. What fires it reports its failure and
 * hands its promise here, so whoever has to know when those hooks have ended can wait for that.
 */
export class BackgroundHooks {
  private readonly running = new Set<Promise<void>>();

  /** Hold `hook` until it settles, whichever way. */
  readonly track: TTrackBackgroundHook = (hook) => {
    const release = (): void => void this.running.delete(held);
    const held: Promise<void> = hook.then(release, release);
    this.running.add(held);
  };

  /** Resolves once none is running, a hook handed over during the wait included. Never rejects. */
  async whenSettled(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }
}
