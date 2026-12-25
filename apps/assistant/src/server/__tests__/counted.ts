/** How much is asked of a database, for tests of what a piece of work costs, on any machine and at any time. */
import type { ISql } from '@robota-sdk/service-kit';

export interface IAsked {
  statements: number;
  /** The rows they brought. */
  rows: number;
}

/** Counts from now on; what it gives back tells what was asked since it was called last. */
export function counted(sql: ISql): () => IAsked {
  let asked: IAsked = { statements: 0, rows: 0 };
  const count = (rows: number) => {
    asked = { statements: asked.statements + 1, rows: asked.rows + rows };
  };
  const all = sql.all.bind(sql);
  const run = sql.run.bind(sql);
  sql.all = (statement, ...params) => {
    const rows = all(statement, ...params);
    count(rows.length);
    return rows;
  };
  sql.run = (statement, ...params) => {
    run(statement, ...params);
    count(0);
  };
  return () => {
    const since = asked;
    asked = { statements: 0, rows: 0 };
    return since;
  };
}
