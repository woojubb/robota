/**
 * Case stores: one held in memory (for tests, and for a host that keeps state elsewhere) and one in an
 * owner-only `cases.json`, rewritten atomically. The file keeps every open case and the newest closed
 * ones up to a bound, so an agent that runs for years does not grow without limit.
 */
import type { IStateFiles } from '../base/host/host.js';
import type { ICase, ICaseStore } from './types.js';

const CASE_ID = /^case-[a-z0-9]{1,40}$/;
const CLOSED_KEPT = 500;

export function createMemoryCaseStore(): ICaseStore {
  const cases = new Map<string, ICase>();
  return {
    list: async () => [...cases.values()],
    get: async (id) => cases.get(id),
    put: async (item) => {
      cases.set(item.id, item);
    },
  };
}

/** Every open case, and the closed ones that closed last. */
function bounded(cases: ICase[]): ICase[] {
  const closed = cases
    .filter((item) => item.state === 'closed')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
    .slice(0, CLOSED_KEPT);
  return [...cases.filter((item) => item.state === 'open'), ...closed];
}

/** The cases file in the given folder. */
export function createFileCaseStore(files: IStateFiles): ICaseStore {
  const read = (): Record<string, ICase> => {
    const text = files.read('cases.json');
    return text === undefined ? {} : (JSON.parse(text) as Record<string, ICase>);
  };
  return {
    list: async () => Object.values(read()),
    // A record's own entry only: an id such as `constructor` must not reach the object's prototype.
    get: async (id) => {
      const cases = read();
      return Object.hasOwn(cases, id) ? cases[id] : undefined;
    },
    put: async (item) => {
      if (!CASE_ID.test(item.id)) throw new Error(`Invalid case id: ${item.id}`);
      const kept = bounded(Object.values({ ...read(), [item.id]: item }));
      files.write(
        'cases.json',
        `${JSON.stringify(Object.fromEntries(kept.map((entry) => [entry.id, entry])), null, 2)}\n`,
      );
    },
  };
}
