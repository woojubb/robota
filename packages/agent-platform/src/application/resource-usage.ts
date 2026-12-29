import type {
  IResourceEvent,
  IResourceMeasure,
  IResourceQuery,
  IResourceReport,
  IResourceRow,
  IRunEvent,
  TResourceMeter,
} from '../contracts/index.js';
import { parseResourceEvent, parseResourceQuery } from '../contracts/schemas.js';
import type { ISupplyPolicy } from '../domain/supply.js';
import type { IProject } from '../domain/records.js';
import { DomainError } from '../kernel/errors.js';
import { stableStringify } from '../kernel/ids.js';
import type { IRunRecords } from './ports.js';

/** Only a deployment can name its metered capabilities and the applications it trusts to report work. */
export interface IResourcePolicy {
  supply?: ISupplyPolicy;
  meters?: Readonly<Record<string, TResourceMeter>>;
  accepts?: (project: IProject, event: IResourceEvent) => boolean;
}

async function findProject(tx: IRunRecords, id: string) {
  const project = await tx.getProject(id);
  if (!project) throw new DomainError('not_found', 'Project not found');
  return project;
}

export async function recordResource(
  tx: IRunRecords,
  policy: IResourcePolicy,
  projectId: string,
  input: IResourceEvent,
  now: string,
) {
  const event = parseResourceEvent(input);
  const project = await findProject(tx, projectId);
  if (project.status !== 'active')
    throw new DomainError('project_suspended', 'This project is suspended');
  if (!policy.accepts?.(project, event))
    throw new DomainError('forbidden', 'This project cannot report that resource');
  const previous = await tx.getResource(projectId, event.id);
  if (previous) {
    if (stableStringify(previous) !== stableStringify(event))
      throw new DomainError(
        'invalid_request',
        'A resource event id cannot be reused for different work',
      );
    return { recorded: false };
  }
  if (event.at > now)
    throw new DomainError('invalid_request', 'The observation must already have happened');
  await tx.putResource(projectId, event);
  return { recorded: true };
}

/** Never turn a missing observation into a measured zero, or round an unsafe total. */
function add(a: number | null | undefined, b: number | null): number | null {
  if (b === null) return a ?? null;
  const sum = (a ?? 0) + b;
  if (!Number.isSafeInteger(b) || b < 0 || !Number.isSafeInteger(sum))
    throw new DomainError(
      'invalid_request',
      'The measurement is out of range. Request a smaller window.',
    );
  return sum;
}

function combine(row: IResourceRow, item: IResourceMeasure) {
  row.observations++;
  if (
    (row.observations > 1 && row.quantity === null) ||
    item.quantity === null ||
    item.quantityIncomplete
  )
    row.quantityIncomplete = true;
  row.quantity = add(row.quantity, item.quantity);
  if (item.costMicroUsd !== undefined) {
    if (row.costMicroUsd === null || item.costMicroUsd === null || item.costIncomplete)
      row.costIncomplete = true;
    row.costMicroUsd = add(row.costMicroUsd, item.costMicroUsd);
  }
}

function projectRun(policy: IResourcePolicy, event: IRunEvent): IResourceMeasure[] {
  const { capability, usage } = event;
  // Cancellation before dispatch and a never-started run have no executor observation.
  if (!usage) return [];
  const meters = policy.meters;
  const meter = meters && Object.hasOwn(meters, capability) ? meters[capability] : undefined;
  if (meter) return meter(usage);
  return [
    {
      service: 'capability',
      action: capability,
      unit: 'unit',
      quantity: usage.status === 'reported' ? usage.units : null,
      costMicroUsd: null,
    },
  ];
}

export async function resourceUsage(
  tx: IRunRecords,
  policy: IResourcePolicy,
  projectId: string,
  input: IResourceQuery,
): Promise<IResourceReport> {
  const { from, to, service, action } = parseResourceQuery(input);
  await findProject(tx, projectId);
  const groups = new Map<string, IResourceRow>();
  const include = (source: IResourceRow['source'], outcome: string, item: IResourceMeasure) => {
    if ((service && service !== item.service) || (action && action !== item.action)) return;
    const key = JSON.stringify([item.service, item.action, item.unit, source, outcome]);
    let row = groups.get(key);
    if (!row) {
      row = {
        source,
        outcome,
        service: item.service,
        action: item.action,
        unit: item.unit,
        quantity: null,
        observations: 0,
      };
      groups.set(key, row);
    }
    combine(row, item);
  };
  await tx.visitResources(projectId, from + 'T00:00:00.000Z', to + 'T23:59:59.999Z', (event) => {
    if ('type' in event) {
      for (const measure of projectRun(policy, event)) include('platform', event.status, measure);
    } else {
      const { service, action, unit, outcome } = event;
      include('application', outcome, { service, action, unit, quantity: 1, costMicroUsd: null });
    }
  });
  const rows = [...groups.keys()].sort().map((key) => groups.get(key)!);
  let costMicroUsd: number | null = null;
  let costIncomplete = false;
  for (const row of rows) {
    if (row.costMicroUsd === undefined) continue;
    if (row.costMicroUsd === null || row.costIncomplete) costIncomplete = true;
    costMicroUsd = add(costMicroUsd, row.costMicroUsd);
  }
  return { projectId, from, to, rows, costMicroUsd, costIncomplete };
}
