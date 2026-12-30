/** Who the person is to the assistant, and how it may speak up. */
import { bounded, isClock, quietUntil, validTimeZone } from '@robota-sdk/service-kit';

import { LIMITS, LOCALES, type IProfile, type TLocale } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IFeature } from '../person/feature';
import type { IHost, IPorts, IProfiles } from '../person/ports';
import { words } from '../messages/thread';

export interface IOpening {
  email: string;
  locale: TLocale;
  zone: string;
}

const TABLES = [
  [
    `CREATE TABLE profile (one INTEGER PRIMARY KEY CHECK (one = 1), email TEXT NOT NULL, locale TEXT NOT NULL,
      zone TEXT NOT NULL, call_me TEXT, speech TEXT NOT NULL DEFAULT 'polite',
      quiet_on INTEGER NOT NULL DEFAULT 1, quiet_from TEXT NOT NULL DEFAULT '23:00', quiet_to TEXT NOT NULL DEFAULT '08:00',
      mail_on INTEGER NOT NULL DEFAULT 1, visited_at INTEGER NOT NULL, opened_at INTEGER NOT NULL)`,
  ],
  [
    `ALTER TABLE profile ADD COLUMN browser_host TEXT NOT NULL DEFAULT 'managed'
      CHECK (browser_host IN ('managed', 'test'))`,
  ],
] as const;

const speeches = ['polite', 'casual'] as const;
const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : refuse('invalid'));
const clock = (value: unknown): string =>
  typeof value === 'string' && isClock(value) ? value : refuse('invalid');
const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : refuse('invalid');

const nameOf = (value: unknown): string =>
  bounded(value, LIMITS.nameChars, { allowEmpty: true }) ?? refuse('invalid');

/** What a model gave a value: it writes `null` for what it leaves out. */
const given = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([name, part]) =>
          part === null || part === undefined ? [] : [[name, given(part)]],
        ),
      )
    : value;

export function createProfile(core: ICore, ports: IPorts, host: IHost) {
  const row = () => core.sql.all('SELECT * FROM profile')[0] ?? refuse('unavailable');
  const set = (column: string, value: string | number | null) =>
    core.sql.run(`UPDATE profile SET ${column} = ?`, value);

  const port: IProfiles = {
    get(): IProfile {
      const kept = row();
      return {
        email: String(kept['email']),
        locale: kept['locale'] as TLocale,
        zone: String(kept['zone']),
        ...(kept['call_me'] === null ? {} : { callMe: String(kept['call_me']) }),
        speech: kept['speech'] as IProfile['speech'],
        briefing: ports.agenda.briefing(),
        quiet: {
          on: kept['quiet_on'] === 1,
          from: String(kept['quiet_from']),
          to: String(kept['quiet_to']),
        },
        mailReminders: kept['mail_on'] === 1,
        browserHost: kept['browser_host'] as IProfile['browserHost'],
        testBrowserAllowed: host.testBrowserAllowed?.(String(kept['email'])) ?? false,
        devices: ports.delivery.devices(),
      };
    },
    zone: () => String(row()['zone']),
    locale: () => row()['locale'] as TLocale,
    visited: () => set('visited_at', core.now()),
    lastVisit: () => Number(row()['visited_at']),
    openedAt: () => Number(row()['opened_at']),
    quietUntil(now) {
      const kept = row();
      if (kept['quiet_on'] !== 1) return undefined;
      const hours = { from: String(kept['quiet_from']), to: String(kept['quiet_to']) };
      return quietUntil(hours, now, String(kept['zone']));
    },
  };

  /** Takes what is given and leaves the rest; the whole of it or nothing. */
  function apply(change: Record<string, unknown>): IProfile {
    return core.change((at) => {
      if ('locale' in change)
        set('locale', LOCALES.find((one) => one === change['locale']) ?? refuse('invalid'));
      if ('speech' in change)
        set('speech', speeches.find((one) => one === change['speech']) ?? refuse('invalid'));
      if ('callMe' in change) set('call_me', nameOf(change['callMe']) || null);
      if ('mailReminders' in change) set('mail_on', flag(change['mailReminders']) ? 1 : 0);
      if ('testBrowserAllowed' in change) refuse('invalid');
      if ('browserHost' in change) {
        const choice = change['browserHost'];
        if (choice !== 'managed' && choice !== 'test') return refuse('invalid');
        if (choice === 'test' && !port.get().testBrowserAllowed) refuse('forbidden');
        set('browser_host', choice);
      }
      if ('quiet' in change) {
        const quiet = fields(change['quiet']);
        if ('on' in quiet) set('quiet_on', flag(quiet['on']) ? 1 : 0);
        if ('from' in quiet) set('quiet_from', clock(quiet['from']));
        if ('to' in quiet) set('quiet_to', clock(quiet['to']));
      }
      if ('briefing' in change) {
        const briefing = fields(change['briefing']);
        ports.agenda.setBriefing({
          ...('on' in briefing ? { on: flag(briefing['on']) } : {}),
          ...('at' in briefing ? { at: clock(briefing['at']) } : {}),
        });
      }
      if ('zone' in change) {
        const zone = change['zone'];
        if (typeof zone !== 'string' || !validTimeZone(zone)) refuse('invalid');
        set('zone', zone as string);
        ports.agenda.zoneChanged();
      }
      at.touch('profile');
      return port.get();
    });
  }

  const feature = {
    name: 'profile',
    tables: TABLES,
    routes: {
      'GET /profile': () => ({ profile: port.get() }),
      'PATCH /profile': ({ body }) => ({ profile: apply(body) }),
    },
    tools: [
      {
        name: 'set_preference',
        description:
          'Change what you call the person, how you speak to them, their time zone, or when you speak first.',
        doing: 'planning',
        ownWishOnly: true,
        parameters: {
          type: 'object',
          properties: {
            callMe: { type: 'string' },
            speech: {
              type: 'string',
              enum: speeches,
              description:
                'Only when they say how you should speak to them. That they speak casually themselves is no such wish.',
            },
            zone: { type: 'string', description: 'IANA name, such as Asia/Seoul.' },
            briefing: {
              type: 'object',
              properties: { on: { type: 'boolean' }, at: { type: 'string', description: 'HH:MM' } },
            },
            quiet: {
              type: 'object',
              properties: {
                on: { type: 'boolean' },
                from: { type: 'string' },
                to: { type: 'string' },
              },
            },
          },
        },
        run({ callMe, speech, zone, briefing, quiet }) {
          const now = apply(fields(given({ callMe, speech, zone, briefing, quiet })));
          return {
            output: `Kept. Now: ${JSON.stringify({ callMe: now.callMe, speech: now.speech, zone: now.zone, briefing: now.briefing, quiet: now.quiet })}`,
          };
        },
      },
    ],
    export: () => ({ profile: port.get() }),
  } satisfies IFeature;

  return {
    port,
    feature,
    /** The first sign-in writes who it is and the assistant's first words; a later one changes nothing. */
    open(opening: IOpening): { isNew: boolean } {
      if (core.sql.all('SELECT 1 FROM profile').length > 0) return { isNew: false };
      const now = core.now();
      core.sql.run(
        'INSERT INTO profile (one, email, locale, zone, visited_at, opened_at) VALUES (1, ?, ?, ?, ?, ?)',
        opening.email,
        opening.locale,
        opening.zone,
        now,
        now,
      );
      ports.thread.add({
        id: 'first',
        who: 'assistant',
        cause: 'first',
        text: words[opening.locale].first,
      });
      return { isNew: true };
    },
  };
}
