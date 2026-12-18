/**
 * How the task-catalog stores read a file of records: one by one, so a record that is not what this
 * module writes is left out and counted instead of failing the page.
 */

export interface IRead<T> {
  readonly records: readonly T[];
  readonly issue?: string;
}

/** One file's records out of its text, or none when there is no file. The issue names the kind of record and never a path or the parser's message. */
export function readRecords<T>(
  text: string | undefined,
  key: string,
  noun: { readonly one: string; readonly many: string },
  parse: (raw: unknown) => T,
): IRead<T> {
  if (text === undefined) return { records: [] };
  let raw: unknown;
  try {
    raw = (JSON.parse(text) as Record<string, unknown>)[key];
  } catch {
    // allow-fallback: a file that cannot be read starts empty, and says so as an issue.
    raw = undefined;
  }
  if (!Array.isArray(raw))
    return { records: [], issue: `Saved ${noun.many} could not be read, so none are shown.` };
  const records: T[] = [];
  for (const entry of raw) {
    try {
      records.push(parse(entry));
    } catch {
      // allow-fallback: one record that is not valid is left out and counted in the issue below.
    }
  }
  const skipped = raw.length - records.length;
  if (skipped === 0) return { records };
  return {
    records,
    issue:
      skipped === 1
        ? `1 saved ${noun.one} could not be read and is not shown.`
        : `${skipped} saved ${noun.many} could not be read and are not shown.`,
  };
}
