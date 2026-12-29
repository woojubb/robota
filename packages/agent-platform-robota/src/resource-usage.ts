import type { IResourceMeasure, IUsage, TResourceMeter } from '@robota-sdk/agent-platform';

import { AGENT_RUN } from './contract/agent-run.js';
import { AGENT_TURN } from './agent-turn.js';
import { MCP_SIGN_IN } from './mcp-oauth.js';
import { MCP_TOOLS } from './mcp-connection.js';

const amount = (value: number) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const count = (value: number) => amount(value) ?? 0;

/** An explicit zero is useful. A missing statement cannot establish that a service was free. */
function charge(value: number | undefined, missing: number) {
  return {
    costMicroUsd: value ?? null,
    ...(missing > 0 && value !== undefined ? { costIncomplete: true } : {}),
  };
}

/** Some older counts cover several actions. Never manufacture a split or sum a subset twice. */
function breakdown(
  total: number,
  parts: IResourceMeasure[],
  remainder: IResourceMeasure,
): IResourceMeasure[] {
  const known = parts.reduce((sum, row) => sum + (row.quantity ?? 0), 0);
  if (known > total) return [{ ...remainder, quantity: total }];
  const rows = parts.filter((row) => row.quantity);
  if (known < total) rows.push({ ...remainder, quantity: total - known });
  return rows;
}

function tokens({ units, detail, status }: IUsage): IResourceMeasure[] {
  const scope = { service: 'model', unit: 'token' };
  const incomplete = status === 'unknown' ? { quantityIncomplete: true } : {};
  const stated = (action: string, quantity: number) => ({
    ...scope,
    action,
    quantity: count(quantity),
    ...incomplete,
  });
  const rows = breakdown(
    units,
    [
      stated('input', detail.promptTokens),
      stated('output', detail.completionTokens),
      { ...scope, action: 'estimate', quantity: count(detail.estimatedUnits) },
    ],
    { ...scope, action: 'unspecified', quantity: 0, ...incomplete },
  );
  for (const [action, value] of [
    ['input', detail.promptTokens],
    ['output', detail.completionTokens],
  ] as const) {
    if (value === 0 || (value === undefined && status === 'unknown')) {
      rows.push({ ...scope, action, quantity: value ?? null, ...incomplete });
    }
  }
  return rows;
}

function agentMeasures(usage: IUsage): IResourceMeasure[] {
  const { detail: d } = usage;
  if (usage.units === 0 && usage.status === 'reported' && Object.keys(d).length === 0) return [];

  const searches = count(d.webSearches);
  const lookups = count(d.webLookupSearches);
  const sites = count(d.webSiteSearches);
  const weather = count(d.weatherForecasts) + count(d.weatherObservations);
  const total = amount(d.chargeMicroUsd);
  const web = amount(d.webChargeMicroUsd);
  const missing = count(d.unstatedCharges);
  const missingWeb = count(d.webUnstatedCharges);

  // Earlier operators reported one total for model and search. A run resumed on a newer
  // executor can include both kinds of segment, so a single split counter is not proof.
  const validSplit =
    sites <= lookups &&
    lookups + weather <= searches &&
    (web === undefined || (total !== undefined && web <= total && lookups > sites)) &&
    missingWeb <= missing;
  const mixed = !validSplit || lookups + weather < searches;
  const searchCost = validSplit ? web : undefined;
  const residual = total === undefined ? undefined : total - (searchCost ?? 0);
  const unpriced = validSplit ? missing - missingWeb : missing;
  // Subtracting a search charge can leave zero even when no model call reported a cost.
  // A known model receipt, including a zero one, is evidence of a partial sum.
  const onlySearchPriced =
    residual === 0 && searchCost !== undefined && unpriced > 0 && count(d.modelCalls) <= unpriced;
  const modelCost = mixed || onlySearchPriced ? undefined : residual;
  const rows: IResourceMeasure[] = [
    {
      service: 'model',
      action: 'inference',
      unit: 'call',
      quantity: amount(d.modelCalls) ?? null,
      ...(count(d.uncountedSegments) > 0 ? { quantityIncomplete: true } : {}),
      ...charge(modelCost, unpriced),
    },
    ...tokens(usage),
    ...breakdown(
      searches,
      [
        {
          service: 'web',
          action: 'search',
          unit: 'search',
          quantity: Math.max(0, lookups - sites),
          ...charge(searchCost, missingWeb),
        },
        { service: 'web', action: 'site-search', unit: 'search', quantity: sites },
        {
          service: 'weather',
          action: 'forecast',
          unit: 'lookup',
          quantity: count(d.weatherForecasts),
          costMicroUsd: null,
        },
        {
          service: 'weather',
          action: 'observation',
          unit: 'lookup',
          quantity: count(d.weatherObservations),
          costMicroUsd: null,
        },
      ],
      { service: 'web', action: 'lookup', unit: 'lookup', quantity: 0, costMicroUsd: null },
    ),
    ...breakdown(
      count(d.webPages),
      [
        {
          service: 'web',
          action: 'read',
          unit: 'page',
          quantity: count(d.webReadPages),
          costMicroUsd: null,
        },
        {
          service: 'web',
          action: 'browse',
          unit: 'page',
          quantity: count(d.webBrowserPages),
          costMicroUsd: null,
        },
      ],
      { service: 'web', action: 'page', unit: 'page', quantity: 0, costMicroUsd: null },
    ),
  ];
  if (mixed && residual !== undefined) {
    rows.push({
      service: 'unattributed',
      action: 'combined',
      unit: 'run',
      quantity: 1,
      ...charge(residual, unpriced),
    });
  }
  return rows;
}

function mcp(action: string, unit: string): TResourceMeter {
  return ({ units, status }) => [
    {
      service: 'mcp',
      action,
      unit,
      quantity: status === 'unknown' && !units ? null : units,
      ...(status === 'unknown' && units ? { quantityIncomplete: true } : {}),
      costMicroUsd: null,
    },
  ];
}

/** Only the capability owner interprets its numeric detail. No request, result or tool payload is read. */
export const runResourceMeters: Record<string, TResourceMeter> = {
  [AGENT_RUN]: agentMeasures,
  [AGENT_TURN]: agentMeasures,
  [MCP_TOOLS]: mcp('tools', 'listing'),
  [MCP_SIGN_IN]: mcp('sign-in', 'exchange'),
};
