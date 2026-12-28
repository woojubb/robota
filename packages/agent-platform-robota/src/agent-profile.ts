import {
  DomainError,
  type ICapabilityContext,
  type IConnectionKind,
} from '@robota-sdk/agent-platform';
import { z } from 'zod';

import { AGENT_PROFILE_KIND, type IAgentRunRequest } from './contract/agent-run.js';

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
  })
  .strict();

function parseProfile(config: unknown) {
  const result = profileSchema.safeParse(config);
  if (!result.success)
    throw new DomainError('invalid_request', 'Invalid agent tool settings or time zone');
  return result.data;
}

/** A named tool selection. The directory supplies project scoping and update/delete semantics. */
export function createAgentProfileKind(): IConnectionKind {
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
          operatorOnly: true,
          help: 'Searches send the query to external services and may incur charges.',
        },
        {
          key: 'readPage',
          label: 'Read pages',
          type: 'boolean',
          required: true,
          operatorOnly: true,
          help: 'Read links in user messages or returned by search.',
        },
      ],
      secrets: { enabled: false, label: '', help: '', example: '' },
    }),
    normalize(config, secrets) {
      if (secrets && Object.keys(secrets).length)
        throw new DomainError('invalid_request', 'An agent profile cannot hold secrets');
      return { config: parseProfile(config) };
    },
  };
}

/** Resolve once on submission, before hashing and dispatch. A waiting run keeps this snapshot. */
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
  const { webSearch, readPage, ...selected } = parseProfile(profile.config);
  return {
    builtins: selected,
    ...(webSearch || readPage
      ? {
          web: {
            ...(!webSearch ? { searches: 0 } : {}),
            ...(!readPage ? { pages: 0 } : {}),
          },
        }
      : {}),
  };
}
