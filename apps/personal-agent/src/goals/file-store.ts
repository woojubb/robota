/**
 * A goal store in an owner-only directory: `goals.json` and `feed.json`, each rewritten atomically,
 * and one `runs/<goal>.json` per goal holding its recent runs. The feed and each goal's run history
 * keep a bounded number of entries, so an agent that runs for years does not grow without limit.
 * A host must serialize reads and writes when multiple processes share this directory.
 */
import type { IStateFiles } from '../base/host/host.js';

import type { IFeedItem, IGoal, IGoalRun, IGoalStore } from './types.js';

const GOAL_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const FEED_ID = /^feed-[a-z0-9]{1,40}$/;
const FEED_LIMIT = 500;
const RUNS_PER_GOAL = 100;

function readJson<T>(files: IStateFiles, name: string, empty: T): T {
  const text = files.read(name);
  return text === undefined ? empty : (JSON.parse(text) as T);
}

function writeJson(files: IStateFiles, name: string, value: unknown): void {
  files.write(name, `${JSON.stringify(value, null, 2)}\n`);
}

const newestFirst = <T extends { readonly id: string }>(items: T[], at: (item: T) => string): T[] =>
  items.sort((a, b) => at(b).localeCompare(at(a)) || b.id.localeCompare(a.id));

/** A record's own entry only: an id such as `constructor` must not reach the object's prototype. */
function own<T>(map: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(map, id) ? map[id] : undefined;
}

/** An approval or a question still waiting for an answer. */
const isWaiting = (item: IFeedItem): boolean =>
  item.approval?.state === 'pending' || item.question?.state === 'open';

/** The newest feed items up to the bound, never dropping one still waiting for an answer. */
function boundedFeed(items: IFeedItem[]): IFeedItem[] {
  const sorted = newestFirst(items, (item) => item.at);
  const waiting = sorted.filter(isWaiting);
  const rest = sorted
    .filter((item) => !isWaiting(item))
    .slice(0, Math.max(0, FEED_LIMIT - waiting.length));
  return newestFirst([...waiting, ...rest], (item) => item.at);
}

/** The store over one goals folder, which the caller makes; the runs of each goal live in `runs` inside it. */
export function createFileGoalStore(files: IStateFiles): IGoalStore {
  const runs = files.folder('runs');
  const goalsName = 'goals.json';
  const feedName = 'feed.json';
  const feedRecoveryName = 'feed-recovery.json';
  const feedCommitName = 'feed-commit-uncertain.json';
  let failedCommit: string | undefined;
  let knownCommit: string | undefined;
  const runsName = (goalId: string): string => {
    if (!GOAL_ID.test(goalId)) throw new Error(`Invalid goal id: ${goalId}`);
    return `${goalId}.json`;
  };
  const goals = (): Record<string, IGoal> => readJson(files, goalsName, {});
  const readRecovery = (name: string): { readonly id: string; readonly previous: object } => {
    const recovery = readJson<unknown>(files, name, undefined);
    if (typeof recovery !== 'object' || recovery === null || Array.isArray(recovery))
      throw new Error('The feed recovery record is invalid');
    const previous = (recovery as { previous?: unknown }).previous;
    const id = (recovery as { id?: unknown }).id;
    if (typeof previous !== 'object' || previous === null || Array.isArray(previous))
      throw new Error('The feed recovery record is invalid');
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/u.test(id))
      throw new Error('The feed recovery record is invalid');
    return { id, previous };
  };
  const restoreFeed = (name: string): void => {
    writeJson(files, feedName, readRecovery(name).previous);
    files.remove(name);
  };
  const recoverFeed = (): void => {
    if (files.exists(feedCommitName)) {
      const { id } = readRecovery(feedCommitName);
      if (failedCommit === id) {
        restoreFeed(feedCommitName);
        failedCommit = undefined;
      } else if (knownCommit === id) {
        files.remove(feedCommitName);
        knownCommit = undefined;
      } else {
        throw new Error(
          'The feed commit outcome is uncertain; stop all agents and recover the state folder',
        );
      }
    }
    if (files.exists(feedRecoveryName)) restoreFeed(feedRecoveryName);
  };
  const feed = (): Record<string, IFeedItem> => {
    recoverFeed();
    return readJson(files, feedName, {});
  };

  return {
    listGoals: async () => Object.values(goals()),
    getGoal: async (id) => own(goals(), id),
    putGoal: async (goal) => {
      if (!GOAL_ID.test(goal.id)) throw new Error(`Invalid goal id: ${goal.id}`);
      writeJson(files, goalsName, { ...goals(), [goal.id]: goal });
    },
    deleteGoal: async (id) => {
      const { [id]: _removed, ...rest } = goals();
      writeJson(files, goalsName, rest);
      runs.remove(runsName(id));
    },
    putRun: async (run) => {
      const name = runsName(run.goalId);
      const history = readJson<IGoalRun[]>(runs, name, []).filter(
        (existing) => existing.id !== run.id,
      );
      writeJson(
        runs,
        name,
        newestFirst([...history, run], (item) => item.startedAt).slice(0, RUNS_PER_GOAL),
      );
    },
    listRuns: async (goalId, limit) =>
      readJson<IGoalRun[]>(runs, runsName(goalId), []).slice(0, limit),
    putFeedItem: async (item) => {
      if (!FEED_ID.test(item.id)) throw new Error(`Invalid feed item id: ${item.id}`);
      const previous = feed();
      const items = boundedFeed(Object.values({ ...previous, [item.id]: item }));
      const next = Object.fromEntries(items.map((entry) => [entry.id, entry]));
      const waitingPost = !Object.hasOwn(previous, item.id) && isWaiting(item);
      const recoveryId = crypto.randomUUID();
      if (waitingPost) writeJson(files, feedRecoveryName, { id: recoveryId, previous });
      try {
        writeJson(files, feedName, next);
        if (waitingPost) {
          // The rename flushes the folder: a flush that fails after it leaves the commit marked failed,
          // a rename that fails leaves nothing marked.
          failedCommit = recoveryId;
          try {
            files.rename(feedRecoveryName, feedCommitName);
          } catch (error) {
            if (!files.exists(feedCommitName)) failedCommit = undefined;
            throw error;
          }
          failedCommit = undefined;
          knownCommit = recoveryId;
          try {
            files.remove(feedCommitName);
            knownCommit = undefined;
          } catch {
            // A confirmed commit remains closed to other hosts until cleanup succeeds.
          }
        }
      } catch (error) {
        try {
          if (
            files.exists(feedRecoveryName) ||
            (failedCommit === recoveryId && files.exists(feedCommitName))
          )
            recoverFeed();
          else if (JSON.stringify(readJson(files, feedName, {})) === JSON.stringify(next))
            writeJson(files, feedName, previous);
        } catch {
          // Retain the recovery record until the feed can be restored.
        }
        throw error;
      }
    },
    getFeedItem: async (id) => own(feed(), id),
    listFeed: async (limit) =>
      newestFirst(Object.values(feed()), (item) => item.at).slice(0, limit),
  };
}
