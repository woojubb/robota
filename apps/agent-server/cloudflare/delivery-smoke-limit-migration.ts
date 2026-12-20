import type { IDurableObjectSqlStorage } from '@robota-sdk/agent-platform/cloudflare';

const MARKER = 'hosted_delivery_smoke_daily_units_50000';
const NAME = 'delivery-smoke';
const PROJECT_ID = /^p_[a-z0-9]{16}$/u;

type ISynchronousSqlStorage = IDurableObjectSqlStorage & {
  transactionSync<T>(work: () => T): T;
};

export type TDeliveryLimitMigration = 'changed' | 'already' | 'skipped';

/** Repair the one delivery project whose former allowance cannot cover the live checks. */
export function migrateDeliverySmokeDailyUnits(
  storage: ISynchronousSqlStorage,
  environment: string | undefined,
  projectId: string | undefined,
): TDeliveryLimitMigration {
  if (environment !== 'production' || !projectId || !PROJECT_ID.test(projectId)) return 'skipped';

  return storage.transactionSync(() => {
    const sql = storage.sql;
    const marker = sql.exec('SELECT value FROM meta WHERE key = ?', MARKER).toArray()[0];
    if (marker) return marker.value === projectId ? 'already' : 'skipped';

    // Operator project names are not unique. A second operator match makes this ambiguous.
    const named = sql
      .exec(
        "SELECT id, json_type(body, '$.ownerId') AS owner_type, json_extract(body, '$.status') AS status, json_extract(body, '$.limits.dailyUnitLimit') AS daily_unit_limit FROM projects WHERE json_extract(body, '$.name') = ? AND json_type(body, '$.ownerId') IS NULL LIMIT 2",
        NAME,
      )
      .toArray();
    const target = named[0];
    if (
      named.length !== 1 ||
      target?.id !== projectId ||
      target.owner_type !== null ||
      target.status !== 'active' ||
      target.daily_unit_limit !== 20_000
    )
      return 'skipped';

    const changed = sql
      .exec(
        "UPDATE projects SET body = json_set(body, '$.limits.dailyUnitLimit', 50000) WHERE id = ? AND json_extract(body, '$.name') = ? AND json_type(body, '$.ownerId') IS NULL AND json_extract(body, '$.status') = 'active' AND json_extract(body, '$.limits.dailyUnitLimit') = 20000 RETURNING id",
        projectId,
        NAME,
      )
      .toArray();
    if (changed.length !== 1) return 'skipped';
    sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', MARKER, projectId).toArray();
    return 'changed';
  });
}
