// Run on the owning unit volume. This reader never opens a writable journal.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (process.argv.length !== 3) {
  console.error('Usage: node inspect-model-operations.mjs UNIT_STATE_DIRECTORY');
  process.exitCode = 2;
} else {
  let db;
  try {
    db = new DatabaseSync(join(process.argv[2], 'model-operations', 'operations.sqlite'), {
      readOnly: true,
    });
    const rows = db
      .prepare(
        `
      SELECT operationId, status, attempts, createdAt, updatedAt
      FROM operations
      WHERE status IN ('dispatched', 'retryable', 'uncertain', 'tool_pending')
      ORDER BY rowid
    `,
      )
      .all();
    console.log(JSON.stringify(rows, null, 2));
  } catch {
    console.error('The model operation journal could not be read.');
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
