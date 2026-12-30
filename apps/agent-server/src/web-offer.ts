import type { IProjectWebLimits } from '@robota-sdk/agent-platform-robota/capability';
import rates from './supply-rates.json' with { type: 'json' };

export const projectWebLimits: IProjectWebLimits = {
  searches: rates.limits.searchPerRun,
  pages: rates.limits.pagesPerRun,
};

/** A configured search service alone never opts a deployment's member accounts into paid lookups. */
export function webOffer(config: {
  webSearch?: string;
  searxngUrl?: string;
  projectWeb?: boolean;
  browserConfigured?: boolean;
}): {
  web?: 'operator-projects';
  projectWeb?: IProjectWebLimits;
  browserConfigured?: boolean;
  searchRecipients?: string;
} {
  if (!config.webSearch && !config.searxngUrl) return {};
  const recipients = [
    ...(config.searxngUrl ? ['the configured search endpoint'] : []),
    ...(config.webSearch ? ['Vercel AI Gateway, Parallel and Perplexity'] : []),
  ];
  return {
    web: 'operator-projects',
    ...(config.browserConfigured !== undefined
      ? { browserConfigured: config.browserConfigured }
      : {}),
    ...(config.projectWeb
      ? { projectWeb: projectWebLimits, searchRecipients: recipients.join(' and ') }
      : {}),
  };
}
