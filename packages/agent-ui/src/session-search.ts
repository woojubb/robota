/** A host supplies only the directory fields the viewer is allowed to see. */
export interface ISearchableSession {
  readonly id: string;
  readonly name?: string;
  readonly title?: string;
  readonly preview: string;
  readonly authorship?: 'verified' | 'unverified';
  readonly live?: boolean;
  readonly activity?: 'needs-input' | 'working' | 'idle';
}

export type TSessionActivityFilter = 'all' | 'needs-input' | 'working';

/** Saved or unverified records cannot signal that someone needs to act. */
export function sessionActivity(row: ISearchableSession): ISearchableSession['activity'] {
  if (row.live !== true || row.authorship === 'unverified') return undefined;
  switch (row.activity) {
    case 'needs-input':
    case 'working':
    case 'idle':
      return row.activity;
    default:
      return undefined;
  }
}

function searchable(text: string): string {
  return text.normalize().toLowerCase();
}

/** Keep host order and identity. Never read the transcript or index fields outside the summary. */
export function filterSessionSummaries<T extends ISearchableSession>(
  rows: readonly T[],
  { query, activity = 'all' }: { query: string; activity?: TSessionActivityFilter },
): T[] {
  const needle = searchable(query.trim());
  return rows.filter((row) => {
    if (activity !== 'all' && sessionActivity(row) !== activity) return false;
    return (
      !needle ||
      [row.name, row.title, row.preview, row.id].some(
        (text) => text !== undefined && searchable(text).includes(needle),
      )
    );
  });
}
