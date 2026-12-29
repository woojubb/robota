import type { ISupplyPolicy } from '@robota-sdk/agent-platform';
import rates from './supply-rates.json' with { type: 'json' };

if (
  rates.liveBilling !== false ||
  rates.chargeEffectiveFrom !== null ||
  rates.automaticEnrollment !== false ||
  rates.automaticOverage !== false ||
  rates.automaticRecharge !== false ||
  rates.defaultPaidSpendCapUsdCents !== 0 ||
  rates.currency !== 'USD' ||
  rates.ownerApproval !== 'approved'
)
  throw new Error('Only approved, non-collecting supply quotes may be served');

const tokens = Object.keys(rates.ratesUsdPerMillionTokens);
const model = [
  'modelCall',
  ...tokens,
  ...tokens.map((k) => 'long' + k.charAt(0).toUpperCase() + k.slice(1)),
];
const web = ['paidSearch', 'readPage', 'browserPage'];

export const supply: ISupplyPolicy = {
  catalog: {
    ...rates,
    currency: rates.currency,
    liveBilling: rates.liveBilling,
    chargeEffectiveFrom: rates.chargeEffectiveFrom,
    automaticEnrollment: rates.automaticEnrollment,
    automaticOverage: rates.automaticOverage,
    automaticRecharge: rates.automaticRecharge,
    defaultPaidSpendCapUsdCents: rates.defaultPaidSpendCapUsdCents,
  },
  measure(capability, { detail, status }, outcome) {
    const quantities: Record<string, number> = {};
    if (!['agent.run@1', 'agent.turn@1'].includes(capability) || outcome === 'failed')
      return { quantities, incomplete: false };
    // A cancellation proves no delivered model response. Independently delivered tools still count.
    // A running estimate is deliberately unknown. Only a settled receipt must be complete.
    let incomplete =
      (status === 'unknown' && outcome !== 'running') ||
      !!detail.unverifiedCalls ||
      !!detail.conflictingCalls ||
      !!detail.unverifiedSearches ||
      !!detail.unverifiedDeliveries ||
      (outcome === 'succeeded' && !detail.modelCall);
    const includeModel = outcome !== 'cancelled' && !detail.conflictingCalls;
    for (const key of includeModel ? [...web, ...model] : web) {
      if (!detail[key]) continue;
      if (!Number.isSafeInteger(detail[key]) || detail[key] < 0) incomplete = true;
      else quantities[key] = detail[key];
    }
    return { quantities, incomplete };
  },
  application({ service, outcome }) {
    const quantities: Record<string, number> = {};
    if (service === 'scheduler' && outcome === 'triggered') quantities.scheduledOccurrence = 1;
    if (service === 'email' && outcome === 'accepted') quantities.acceptedMessage = 1;
    return { quantities, incomplete: outcome === 'unknown' };
  },
  ceiling(detail) {
    if (detail.nextUnbounded) return null;
    const maximum: Record<string, number> = {};
    if (detail.nextInputMax || detail.nextOutputMax) {
      if (!detail.nextInputMax || !detail.nextOutputMax) return null;
      const long = detail.nextInputMax > rates.longContext.aboveInputTokensIncludingCache;
      maximum.modelCall = 1;
      maximum[long ? 'longCacheWrite1h' : 'cacheWrite1h'] = detail.nextInputMax;
      maximum[long ? 'longOutput' : 'output'] = detail.nextOutputMax;
    }
    if (detail.nextPaidSearch) maximum.paidSearch = detail.nextPaidSearch;
    if (detail.nextReadPage) maximum.readPage = detail.nextReadPage;
    if (detail.nextBrowserPage) maximum.browserPage = detail.nextBrowserPage;
    return maximum;
  },
};
