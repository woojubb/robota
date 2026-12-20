import type { IDurableObjectSqlStorage } from '@robota-sdk/agent-platform/cloudflare';

const FORMER_MARKER = 'hosted_member_project_daily_units_400000';
const MARKER = 'hosted_member_project_daily_units_1000000';

/** Existing member projects store their creation-time limit in the project record. */
export function migrateMemberProjectDailyUnits(storage: IDurableObjectSqlStorage): void {
  const sql = storage.sql;
  if (sql.exec('SELECT value FROM meta WHERE key = ?', FORMER_MARKER).toArray().length > 0) return;

  sql
    .exec(
      "UPDATE projects SET body = json_set(body, '$.limits.dailyUnitLimit', 400000) WHERE json_extract(body, '$.ownerId') IS NOT NULL AND json_extract(body, '$.limits.dailyUnitLimit') = 200000",
    )
    .toArray();
  sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', FORMER_MARKER, 'done').toArray();
}

/** Raise stored member defaults once without changing usage or later operator settings. */
export function migrateMemberProjectDailyUnitsToMillion(storage: IDurableObjectSqlStorage): void {
  const sql = storage.sql;
  if (sql.exec('SELECT value FROM meta WHERE key = ?', MARKER).toArray().length > 0) return;

  sql
    .exec(
      "UPDATE projects SET body = json_set(body, '$.limits.dailyUnitLimit', 1000000) WHERE json_extract(body, '$.ownerId') IS NOT NULL AND json_extract(body, '$.limits.dailyUnitLimit') = 400000",
    )
    .toArray();
  sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', MARKER, 'done').toArray();
}
