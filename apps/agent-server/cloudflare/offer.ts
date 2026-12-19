export interface IOfferLimits {
  /** Projects an account may own, and runs each may have working at once. */
  projects: number;
  runs: number;
  /** Tokens of each capability in a UTC day: one project's, and all of an account's together. */
  projectUnits: number;
  accountUnits: number;
  /** Runs an account may start in a UTC day, over all its projects and capabilities. */
  accountRuns: number;
  /** Days a finished run is kept. */
  keptDays: number;
}

const number = new Intl.NumberFormat('en-US');

/** Said only where one project may use less than the account. */
const inOneProject = ({ projectUnits, accountUnits }: IOfferLimits): string =>
  projectUnits < accountUnits ? `; up to ${number.format(projectUnits)} in one project` : '';

/** What the console tells people an account gets, with the limits the server keeps. */
export function offerOf(limits: IOfferLimits) {
  return {
    title: 'Free plan, no card needed',
    text: [
      'Everything on this page is included: your own tools, conversations that continue, MCP servers with approval, signed webhooks, and a playground to try it all in the browser.',
      'At a limit, a new run is refused before anything starts, and it is not counted; a run under way stops where the tokens end. The day starts over at 00:00 UTC. The free plan shares one capacity, so on a busy day a run can be refused earlier.',
      'We will keep raising these amounts. If you need more now, tell us what you are building.',
    ].join('\n\n'),
    items: [
      {
        label: 'Projects',
        value: number.format(limits.projects),
        note: 'Each with its own keys, MCP servers, webhook and usage.',
      },
      {
        label: 'Runs a day',
        value: number.format(limits.accountRuns),
        note: 'All your projects together. A run is one question to an agent, with every step and tool call it takes.',
      },
      {
        label: 'Tokens a day',
        value: number.format(limits.accountUnits),
        note: `For each capability, all your projects together${inOneProject(limits)}. An agent that looks something up and answers takes about 4,000, so tokens can end a day before runs do.`,
      },
      {
        label: 'Runs at a time',
        value: number.format(limits.runs),
        note: 'In each project. A run that waits for your tool or your decision does not count.',
      },
      {
        label: 'Finished runs kept',
        value: `${number.format(limits.keptDays)} days`,
        note: 'With their results. A conversation can go on from a run that succeeded.',
      },
    ],
  };
}
