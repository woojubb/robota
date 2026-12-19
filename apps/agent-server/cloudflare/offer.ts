export interface IOfferLimits {
  /** Projects an account may own, and runs each may have working at once. */
  projects: number;
  runs: number;
  /** Tokens of each capability in a UTC day: one project's, and all of an account's together. */
  projectUnits: number;
  accountUnits: number;
  /** Runs an account may start in a UTC day, over all its projects and capabilities. */
  accountRuns: number;
}

const number = new Intl.NumberFormat('en-US');

/** What the console tells people an account gets, from the limits the server keeps. */
export function offerText({
  projects,
  runs,
  projectUnits,
  accountUnits,
  accountRuns,
}: IOfferLimits): string {
  const agents = runs === 1 ? 'one agent' : `${runs} agents`;
  return [
    `No card and nothing to pay. An account has up to ${projects} projects; each runs ${agents} at a time and uses up to ${number.format(projectUnits)} tokens a day of each capability, and your projects together up to ${number.format(accountUnits)} tokens and ${number.format(accountRuns)} runs.`,
    'Everyone shares one free capacity. On a busy day a new run can be refused until 00:00 UTC; nothing starts then and nothing is counted.',
  ].join('\n\n');
}
