/** A channel has one mounted view. A previous mount may release its subscription late. */
export class TuiChannelChanges {
  current: (() => void) | null = null;

  readonly notify = (): void => this.current?.();

  subscribe(onChange: () => void): () => void {
    // Each subscription owns a distinct callback even when React reuses onChange.
    const listener = (): void => onChange();
    this.current = listener;
    return () => {
      if (this.current === listener) this.current = null;
    };
  }
}
