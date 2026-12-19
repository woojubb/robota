/** The small SQL port a store is written against: SQLite inside a Durable Object, `node:sqlite` under test. */

export type TSqlValue = string | number | null;
export type TRow = Record<string, TSqlValue>;

export interface ISql {
  all(sql: string, ...params: TSqlValue[]): TRow[];
  run(sql: string, ...params: TSqlValue[]): void;
  /** Everything inside commits together; a throw undoes it all. */
  transaction<T>(fn: () => T): T;
}

export const textOf = (row: TRow, key: string): string => String(row[key] ?? '');
export const numberOf = (row: TRow, key: string): number => Number(row[key] ?? 0);

/** The UTC day a moment is counted in. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
