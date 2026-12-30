import type { IPersonalUsageState, IWsSessionState } from '../hooks/session-client-types.js';

export type TUsageBreakdown = 'model' | 'provider' | 'surface' | 'source' | 'activity';

// Titles come from this workspace’s local listing, never from the report.
export type TPersonalUsageDashboardState = IPersonalUsageState &
  Pick<IWsSessionState, 'sessionListing'>;

export type TPersonalUsageReport = NonNullable<TPersonalUsageDashboardState['personalUsageReport']>;

export type TPersonalUsageDimension = TPersonalUsageReport['byModel'][number];
