import type {
  IModelEffortCapability,
  IModelLimits,
  IModelPrice,
  IProviderModelCatalogEntry,
  IProviderModelEffortTable,
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
  ISourceDated,
  TProviderModelLifecycle,
} from '@robota-sdk/agent-core';

/** What one vendor model row states. A member the row omits was stated by nobody. */
export interface IModelRow {
  readonly displayName: string;
  /** Absent means active. */
  readonly lifecycle?: TProviderModelLifecycle;
  readonly limits?: IModelLimits;
  readonly price?: IModelPrice;
  readonly effort?: IModelEffortCapability;
}

/** One vendor's model facts: a row per model, each kind of fact dated by its own source. */
export interface IVendorModels {
  /** One source per kind of fact. A kind with no source has no facts in rows. */
  readonly sources: {
    readonly models: ISourceDated;
    readonly limits?: ISourceDated;
    readonly price?: ISourceDated;
    readonly effort?: ISourceDated;
  };
  readonly rows: Readonly<Record<string, IModelRow>>;
  /** Dated IDs that name the same model as a row: snapshot ID -> row ID. A snapshot answers with its row. */
  readonly snapshots?: Readonly<Record<string, string>>;
}

/** The per-kind tables the provider machinery reads, projected from the rows. */
export interface IVendorModelTables {
  readonly limits?: IProviderModelLimitsTable;
  readonly price?: IProviderModelPriceTable;
  readonly effort?: IProviderModelEffortTable;
  /** One entry per offered row; snapshot IDs are not listed and an unavailable row is not offered. */
  readonly catalog: readonly IProviderModelCatalogEntry[];
}

function projectKind<T>(
  models: IVendorModels,
  source: ISourceDated | undefined,
  pick: (row: IModelRow) => T | undefined,
):
  | { readonly verifiedAt: string; readonly sourceUrl: string; readonly models: Record<string, T> }
  | undefined {
  if (source === undefined) return undefined;
  const entries: Record<string, T> = {};
  for (const [id, row] of Object.entries(models.rows)) {
    const fact = pick(row);
    if (fact !== undefined) entries[id] = fact;
  }
  for (const [snapshotId, rowId] of Object.entries(models.snapshots ?? {})) {
    const row = models.rows[rowId];
    if (row === undefined) throw new Error(`Snapshot ${snapshotId} names unknown row ${rowId}`);
    const fact = pick(row);
    if (fact !== undefined) entries[snapshotId] = fact;
  }
  return { verifiedAt: source.verifiedAt, sourceUrl: source.sourceUrl, models: entries };
}

/** Projects the rows into the tables the provider machinery reads; snapshot IDs are keys of every table. */
export function projectVendorModels(models: IVendorModels): IVendorModelTables {
  const { sources } = models;
  const limits = projectKind(models, sources.limits, (row) => row.limits);
  const price = projectKind(models, sources.price, (row) => row.price);
  const effort = projectKind(models, sources.effort, (row) => row.effort);
  const catalog: IProviderModelCatalogEntry[] = [];
  for (const [id, row] of Object.entries(models.rows)) {
    const lifecycle = row.lifecycle ?? 'active';
    if (lifecycle === 'unavailable') continue;
    const contextWindow = sources.limits === undefined ? undefined : row.limits?.contextWindow;
    catalog.push({
      id,
      displayName: row.displayName,
      ...(contextWindow !== undefined && { contextWindow }),
      lifecycle,
      sourceUrl: sources.models.sourceUrl,
      lastVerifiedAt: sources.models.verifiedAt,
    });
  }
  return {
    ...(limits && { limits }),
    ...(price && { price }),
    ...(effort && { effort }),
    catalog,
  };
}
