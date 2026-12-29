import type {
  ISupplyBudget,
  ISupplyProject,
  ISupplyStatement,
  IUsage,
} from '../contracts/index.js';
import { parseSupplyBudget } from '../contracts/schemas.js';
import { addUsage } from '../domain/run.js';
import type { IRun } from '../domain/records.js';
import { usdCents, roundUsdCents } from '../domain/settlement.js';
import { priceBook, type ISupplyPolicy } from '../domain/supply.js';
import { DomainError } from '../kernel/errors.js';
import type { IRunRecords } from './ports.js';
import { Settlement } from './settlement.js';

export function requireSupply(policy?: ISupplyPolicy) {
  if (!policy) throw new DomainError('not_found', 'No supply schedule is offered here');
  return policy;
}

function wallet(
  tx: IRunRecords,
  { catalog, sponsoredMonthlyUsdCents }: ISupplyPolicy,
  now: string,
) {
  return new Settlement(tx, { ...catalog, version: catalog.id, sponsoredMonthlyUsdCents }, now);
}

export function setBudget(
  tx: IRunRecords,
  policy: ISupplyPolicy,
  now: string,
  account: string,
  input: ISupplyBudget,
) {
  const { month, version, capUsdCents, recurring, projectId } = parseSupplyBudget(input);
  if (
    month !== now.slice(0, 7) ||
    version !== policy.catalog.id ||
    now.slice(0, 10) < policy.catalog.quoteEffectiveFrom
  )
    throw new DomainError('invalid_request', 'Refresh this month and price version before saving');
  return wallet(tx, policy, now).setCap(account, capUsdCents, recurring, projectId);
}

/** Reproducible estimate for the remaining project history. Never used to mutate prepaid balances. */
export async function projectQuote(
  tx: IRunRecords,
  policy: ISupplyPolicy,
  now: string,
  projectId: string,
  month = now.slice(0, 7),
): Promise<ISupplyProject> {
  const { catalog } = policy;
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/u.test(month) ||
    month > now.slice(0, 7) ||
    month < catalog.quoteEffectiveFrom.slice(0, 7)
  )
    throw new DomainError('invalid_request', 'Select a UTC month covered by these prices');
  if (!(await tx.getProject(projectId))) throw new DomainError('not_found', 'Project not found');
  const from =
    (month === catalog.quoteEffectiveFrom.slice(0, 7)
      ? catalog.quoteEffectiveFrom
      : month + '-01') + 'T00:00:00.000Z';
  const end = new Date(month + '-01T00:00:00.000Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  end.setUTCHours(23, 59, 59, 999);
  const quantities = new Map<string, number>();
  let unverified = 0;
  await tx.visitResources(projectId, from, end.toISOString(), (event) => {
    if ('type' in event && (!event.usage || event.type !== 'run.finished')) return;
    const result =
      'type' in event
        ? policy.measure(event.capability, event.usage!, event.status)
        : policy.application(event);
    if (result.incomplete) unverified++;
    for (const [key, count] of Object.entries(result.quantities))
      quantities.set(key, (quantities.get(key) ?? 0) + count);
  });
  const book = priceBook(catalog);
  const lines = [...quantities.keys()].sort().map((key) => {
    const quantity = quantities.get(key)!;
    return { key, quantity, amountPicoUsd: String(book.line(key, quantity)) };
  });
  const grossPicoUsd = String(lines.reduce((sum, line) => sum + BigInt(line.amountPicoUsd), 0n));
  return { version: catalog.id, month, projectId, lines, grossPicoUsd, unverified };
}

export async function statement(
  tx: IRunRecords,
  policy: ISupplyPolicy,
  now: string,
  account: string,
  month = now.slice(0, 7),
): Promise<ISupplyStatement> {
  const { catalog } = policy;
  const budget = await wallet(tx, policy, now).view(account, month);
  if (month < catalog.quoteEffectiveFrom.slice(0, 7) || budget.version !== catalog.id)
    throw new DomainError('invalid_request', 'No applicable price version');
  const projects: ISupplyProject[] = [];
  for (const project of await tx.listProjectsByOwner(account))
    projects.push(await projectQuote(tx, policy, now, project.id, month));
  const gross = projects.reduce((sum, p) => sum + BigInt(p.grossPicoUsd), 0n);
  const free = usdCents(catalog.freeMonthlyUsdCents);
  const netRoundedUsdCents = Number(gross > free ? roundUsdCents(gross - free) : 0n);
  if (!Number.isSafeInteger(netRoundedUsdCents))
    throw new DomainError('invalid_request', 'Quote out of range');
  const alertsPercent = catalog.alertsPercent.filter(
    (percent) => gross * 100n >= free * BigInt(percent),
  );
  return {
    month,
    version: catalog.id,
    liveBilling: false,
    amountDueUsdCents: 0,
    budget,
    quote: {
      grossPicoUsd: String(gross),
      netRoundedUsdCents,
      freeMonthlyUsdCents: catalog.freeMonthlyUsdCents,
      unverified: projects.reduce((sum, p) => sum + p.unverified, 0),
      alertsPercent,
      projects,
    },
  };
}

/** A trusted capacity assignment starts a simulation. No project request can select this path. */
export async function openClaim(
  tx: IRunRecords,
  policy: ISupplyPolicy,
  now: string,
  run: IRun,
  account: string,
) {
  const book = wallet(tx, policy, now);
  if (await book.find(account, run.projectId, run.id))
    throw new DomainError('run_conflict', 'This operation has already been authorized');
  await book.reserve(account, {
    id: run.id,
    projectId: run.projectId,
    identity: run.requestDigest,
    maximumPicoUsd: '0',
  });
}

export async function authorizeStep(
  tx: IRunRecords,
  policy: ISupplyPolicy,
  now: string,
  run: IRun,
  usage: IUsage,
) {
  const { projectId, id } = run;
  const owner = (await tx.getProject(projectId))?.ownerId;
  const book = wallet(tx, policy, now);
  const prior = owner && (await book.find(owner, projectId, id));
  const next = policy.ceiling(usage.detail);
  const evidence = policy.measure(run.capability, addUsage(run.usage, usage), 'running');
  if (
    !owner ||
    !prior ||
    prior.version !== policy.catalog.id ||
    prior.month !== now.slice(0, 7) ||
    !next ||
    evidence.incomplete ||
    run.usage?.status === 'unknown'
  )
    throw new DomainError('quota_exceeded', 'Cannot bound the next operation', {
      reason: 'unverified_supply',
    });
  const prices = priceBook(policy.catalog);
  const maximum = prices.total(evidence.quantities) + prices.total(next);
  await book.adjust(owner, projectId, id, String(maximum));
}

export async function closeClaim(tx: IRunRecords, policy: ISupplyPolicy, now: string, run: IRun) {
  const { id, projectId } = run;
  const owner = (await tx.getProject(projectId))?.ownerId;
  if (!owner) return;
  const book = wallet(tx, policy, now);
  const prior = await book.find(owner, projectId, id);
  if (!prior) return;
  if (run.status === 'failed' || (!run.usage && !run.startedAt)) {
    await book.release(owner, projectId, id);
    return;
  }
  const measure = run.usage && policy.measure(run.capability, run.usage, run.status);
  const amount =
    measure && !measure.incomplete && prior.version === policy.catalog.id
      ? priceBook(policy.catalog).total(measure.quantities)
      : undefined;
  await book.settle(
    owner,
    projectId,
    id,
    amount === undefined || amount > BigInt(prior.maximumPicoUsd) ? null : String(amount),
  );
}
