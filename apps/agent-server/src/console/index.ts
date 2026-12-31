import { consoleAssets, type IConsoleLinks } from '@robota-sdk/agent-platform-console';
import { hostedDirectory } from '../hosted.js';
import { capabilityDetails } from './guides.js';
import { offerOf } from './offer.js';

export const PLATFORM_NAME = 'Robota Platform';

/** Both public hosts describe the same service. Only the browser host serves its pages. */
export function presentation(browser?: { apiUrl?: string; links?: IConsoleLinks }) {
  return {
    clientName: PLATFORM_NAME,
    capabilityDetails,
    ...(browser ? { assets: consoleAssets({ ...browser, title: 'Robota Console' }) } : {}),
  };
}

/** The services people use show what can be built here; the visitor service publishes the platform's terms with its own. */
export const consoleLinks = (
  limits: { accountDailyRuns: number; accountDailyUnits: number },
  keptDays: number,
) => ({
  terms: 'https://frontdesk.robota.io/terms',
  privacy: 'https://frontdesk.robota.io/privacy',
  contact: 'contact@robota.io',
  offer: offerOf({
    projects: hostedDirectory.maxProjectsPerAccount,
    runs: hostedDirectory.memberLimits.maxConcurrentRuns,
    projectUnits: hostedDirectory.memberLimits.dailyUnitLimit,
    accountUnits: limits.accountDailyUnits,
    accountRuns: limits.accountDailyRuns,
    keptDays,
  }),
  showcases: [
    {
      title: 'Robota Front Desk',
      text: 'People make an agent that answers for them from what they tell it, and share it by link. Every answer is a run on this platform, through the same API you get.',
      url: 'https://frontdesk.robota.io',
    },
    {
      title: 'Robota Assistant',
      text: 'People keep plans, get reminders, and ask for help that remembers their conversations. Every answer runs on this platform through its public API.',
      url: 'https://desk.robota.io',
    },
  ],
});
