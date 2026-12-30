import {
  DomainError,
  type ICapabilityContext,
  type IConnectionKind,
} from '@robota-sdk/agent-platform';
import { z } from 'zod';

import {
  AGENT_PROFILE_KIND,
  MAX_WEB_PAGES,
  MAX_WEB_SEARCHES,
  type IAgentRunRequest,
  type IAgentRunWeb,
} from './contract/agent-run.js';

const zone = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'use a valid time zone');

export const builtinSchema = z
  .object({
    weather: z.boolean().optional(),
    dailyFortune: z.boolean().optional(),
    timeZone: zone.optional(),
  })
  .strict();

const profileSchema = builtinSchema
  .extend({
    webSearch: z.boolean().optional(),
    readPage: z.boolean().optional(),
    webBrowser: z.boolean().optional(),
    projectWebConsent: z.boolean().optional(),
  })
  .strict()
  .refine((settings) => !settings.webBrowser || settings.readPage === true, {
    message: 'webBrowser requires readPage',
  });

function parseProfile(config: unknown) {
  const result = profileSchema.safeParse(config);
  if (!result.success)
    throw new DomainError(
      'invalid_request',
      result.error.issues[0]?.code === 'custom'
        ? result.error.issues[0].message
        : 'Invalid agent tool settings or time zone',
    );
  return result.data;
}

/** Explicit host ceilings for a consenting member. A zero disables that tool. */
export interface IProjectWebLimits {
  readonly searches: number;
  readonly pages: number;
}

export const webLimitsSchema = z
  .object({
    searches: z.number().int().min(0).max(MAX_WEB_SEARCHES),
    pages: z.number().int().min(0).max(MAX_WEB_PAGES),
  })
  .strict();

const projectLimits = webLimitsSchema
  .refine(({ searches, pages }) => searches + pages > 0, 'Enable at least one project web tool')
  .readonly()
  .optional();

export function checkedProjectWebLimits(value?: IProjectWebLimits): IProjectWebLimits | undefined {
  return projectLimits.parse(value);
}

interface IProjectBounds extends IProjectWebLimits {
  browser?: boolean;
}

export interface IProjectWeb extends IProjectBounds {
  profile: string;
  withhold?: string[];
}

function grantOf(config: unknown, limits: IProjectWebLimits): IProjectBounds | undefined {
  const settings = profileSchema.safeParse(config);
  if (!settings.success || !settings.data.projectWebConsent) return;
  const { webSearch, readPage, webBrowser } = settings.data;
  const searches = webSearch ? limits.searches : 0;
  const pages = readPage ? limits.pages : 0;
  if (!searches && !pages) return;
  return { searches, pages, browser: !!webBrowser && pages > 0 };
}

function covers(grant: IProjectBounds, requested: IProjectBounds): boolean {
  if (!requested || typeof requested !== 'object') return false;
  const { searches, pages, browser = false } = requested;
  return (
    Number.isInteger(searches) &&
    searches >= 0 &&
    searches <= grant.searches &&
    Number.isInteger(pages) &&
    pages >= 0 &&
    pages <= grant.pages &&
    searches + pages > 0 &&
    typeof browser === 'boolean' &&
    (!browser || (grant.browser === true && pages > 0))
  );
}

/** A queued or resumed run may outlive the original consent or the selected tools. */
export function permitsProjectWeb(
  config: Record<string, unknown>,
  requested: IProjectBounds,
  limits: IProjectWebLimits,
): boolean {
  const grant = grantOf(config, limits);
  return !!grant && covers(grant, requested);
}

export function projectWebGrants(context: ICapabilityContext, limits: IProjectWebLimits) {
  return context.connections.flatMap(({ kind, name, config }) => {
    const grant = kind === AGENT_PROFILE_KIND && grantOf(config, limits);
    return grant ? [{ profile: name, ...grant }] : [];
  });
}

/** A direct request must fit one saved profile. Stable name order keeps retries deterministic. */
export function projectWebFor(
  context: ICapabilityContext,
  web: IAgentRunWeb,
  limits: IProjectWebLimits,
  profile?: string,
): IProjectWeb | undefined {
  const grants = projectWebGrants(context, limits).sort((a, b) =>
    a.profile < b.profile ? -1 : a.profile > b.profile ? 1 : 0,
  );
  for (const grant of grants) {
    if (profile !== undefined && profile !== grant.profile) continue;
    const { searches = grant.searches, pages = grant.pages } = web;
    if ((searches && !grant.searches) || (pages && !grant.pages) || (web.browser && !grant.browser))
      continue;
    if (searches === 0 && pages === 0 && !web.browser) continue;
    const requested = {
      profile: grant.profile,
      searches,
      pages,
      ...(web.browser ? { browser: true } : {}),
      ...(web.withhold ? { withhold: web.withhold } : {}),
    };
    if (!covers(grant, requested))
      throw new DomainError(
        'invalid_request',
        `web: per-run limits are searches=${grant.searches}, pages=${grant.pages}. A browser requires at least one page.`,
      );
    return requested;
  }
  return undefined;
}

/** A named tool selection. The directory supplies project scoping and update/delete semantics. */
export function createAgentProfileKind(
  options: {
    projectWeb?: IProjectWebLimits;
    browserConfigured?: boolean;
    /** Public names only. The catalogue is visible before sign-in. */
    searchRecipients?: string;
  } = {},
): IConnectionKind {
  const projectWeb = checkedProjectWebLimits(options.projectWeb);
  const recipients = options.searchRecipients?.trim();
  const disclosure = recipients ? ` Search queries may reach ${recipients}.` : '';
  return {
    kind: AGENT_PROFILE_KIND,
    describe: () => ({
      title: 'Agent tools',
      description:
        'Save a tool selection under the agent name. New runs using this profile get its latest settings.',
      fields: [
        {
          key: 'weather',
          label: 'City weather',
          type: 'boolean',
          required: true,
          help: 'Current observations and forecasts where available. Only the city area is used for the lookup.',
        },
        {
          key: 'dailyFortune',
          label: 'Daily fortune',
          type: 'boolean',
          required: true,
          help: 'For entertainment, generated locally without sending personal details.',
        },
        {
          key: 'timeZone',
          label: 'Time zone',
          type: 'text',
          help: 'For the daily reading, for example Asia/Seoul (default).',
        },
        {
          key: 'webSearch',
          label: 'Web search',
          type: 'boolean',
          required: true,
          operatorOnly: !projectWeb?.searches,
          help: recipients
            ? `Searches may incur charges.${disclosure}`
            : 'Searches send the query to external services and may incur charges.',
        },
        {
          key: 'readPage',
          label: 'Read pages',
          type: 'boolean',
          required: true,
          operatorOnly: !projectWeb?.pages,
          help: 'Read public HTTPS links in the current question or returned by search.',
        },
        ...(projectWeb?.pages && options.browserConfigured
          ? [
              {
                key: 'webBrowser',
                memberOnly: true,
                label: 'Read-only browser',
                type: 'boolean' as const,
                required: true,
                help: `Requires Read pages. Public browser views share the ${projectWeb.pages}-page limit. No visual control.`,
              },
            ]
          : []),
        ...(projectWeb
          ? [
              {
                key: 'projectWebConsent',
                memberConsentFor: [
                  ...(projectWeb.searches ? ['webSearch'] : []),
                  ...(projectWeb.pages ? ['readPage', 'webBrowser'] : []),
                ],
                label: 'Allow web access for this project',
                type: 'boolean' as const,
                required: true,
                help: `Every project key can request the selected tools directly. Queries and page addresses go to external services and can incur shared provider charges.${disclosure} Without consent, web tools stay off for member projects.`,
              },
            ]
          : []),
      ],
      secrets: { enabled: false, label: '', help: '', example: '' },
    }),
    normalize(config, secrets) {
      if (secrets && Object.keys(secrets).length)
        throw new DomainError('invalid_request', 'An agent profile cannot hold secrets');
      const settings = parseProfile(config);
      if (
        (settings.projectWebConsent && !projectWeb) ||
        (settings.webBrowser && !(projectWeb?.pages && options.browserConfigured))
      )
        throw new DomainError('forbidden', 'This host does not offer that web option', {
          reason: 'deployment_disabled',
        });
      return { config: settings };
    },
  };
}

/** A waiting run keeps its selection. External lookups also require a current grant. */
export function selectionOf(
  request: IAgentRunRequest,
  context: ICapabilityContext,
): Pick<IAgentRunRequest, 'builtins' | 'web'> {
  const { agentProfile, builtins, web } = request;
  if (agentProfile === undefined) return { builtins, web };
  if (builtins || web)
    throw new DomainError(
      'invalid_request',
      'agentProfile cannot be combined with builtins or web',
    );
  const profile = context.connections.find(
    (entry) => entry.name === agentProfile && entry.kind === AGENT_PROFILE_KIND,
  );
  if (!profile?.config)
    throw new DomainError('invalid_request', 'Unknown agent profile in this project');
  const {
    webSearch,
    readPage,
    webBrowser,
    projectWebConsent: _consent,
    ...selected
  } = parseProfile(profile.config);
  return {
    builtins: selected,
    ...(webSearch || readPage
      ? {
          web: {
            ...(!webSearch ? { searches: 0 } : {}),
            ...(!readPage ? { pages: 0 } : {}),
            ...(context.ownerId !== undefined && webBrowser ? { browser: true } : {}),
          },
        }
      : {}),
  };
}
