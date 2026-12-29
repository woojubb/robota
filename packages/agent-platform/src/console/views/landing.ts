/**
 * What a visitor sees first. The words about what runs here come from the capability that describes
 * itself for a landing page; the console adds what the platform does for every capability.
 */
import type { ISupplyCatalog } from '../../contracts/supply.js';
import { pricingSection } from './supply.js';
import { codeBlocks, passage, plainText } from '../code.js';
import {
  landingOf,
  modelsOf,
  submitCommand,
  type ILanding,
  type IPassage,
} from '../description.js';
import { el, external, link, svg, type Child } from '../dom.js';
import { count } from '../format.js';
import { usageBody, webhookBody } from '../samples.js';
import { links, state } from '../state.js';

/** For a deployment whose capabilities say nothing about themselves. */
function plain(title: string): ILanding {
  const first = state.capabilities[0];
  return {
    headline: title,
    lead: 'Submit a run over HTTP, read its result, and see what it used. Each project has its own keys and limits.',
    exchange: first
      ? [
          {
            title: 'You send',
            language: 'bash',
            source: submitCommand({
              capability: first.id,
              request: first.detail.example ?? {},
            }),
          },
        ]
      : [],
    points: [],
  };
}

const platformPoints = (capability: string): IPassage[] => [
  {
    title: 'Limits and usage per project',
    text: 'Each project has its own keys, a number of runs at a time and a daily allowance. What a run used is on the run, and added up for the day. A project at its limit is refused before anything starts.',
    code: [{ title: 'GET /v1/usage', language: 'json', source: usageBody(capability) }],
  },
  {
    title: 'Signed webhooks',
    text: 'Get a request when a run finishes or waits for you, instead of asking. Each one is signed with a secret of your project, arrives at least once and in order, and is sent again until your server accepts it.',
    code: [
      { title: 'What your server receives', language: 'json', source: webhookBody(capability) },
    ],
  },
];

/** Where the landing page says what an account gets, for `#/plan`. */
const PLAN_ID = 'plan';

/**
 * The deployment's own words with the amounts it states, or beside the limits its projects get where a
 * view states only those.
 */
function offer(unit: string): HTMLElement | null {
  const { title, text, items } = links.offer;
  if (!title) return null;
  const limits = state.memberLimits;
  const { signedIn, signUp } = state.session;
  return el(
    'section',
    { class: 'plain', id: PLAN_ID },
    el(
      'div',
      {},
      el('h2', {}, title),
      ...(text ? plainText(text) : []),
      el(
        'div',
        { class: 'row' },
        signUp && !signedIn ? link('#/sign-up', 'Get started', 'button') : null,
        links.contact.startsWith('mailto:')
          ? link(links.contact, 'Write to us', 'button secondary')
          : null,
      ),
    ),
    items.length > 0
      ? el(
          'dl',
          { class: 'amounts' },
          ...items.map(({ label, value, note }) =>
            el(
              'div',
              {},
              el('dt', {}, label),
              el('dd', {}, value),
              note ? el('dd', { class: 'note' }, note) : null,
            ),
          ),
        )
      : limits
        ? el(
            'dl',
            { class: 'numbers' },
            el('dt', {}, 'per project and day, for each capability'),
            el('dd', {}, count(limits.dailyUnitLimit, unit)),
            el('dt', {}, 'per project'),
            el('dd', {}, `${count(limits.maxConcurrentRuns, 'run')} at a time`),
          )
        : null,
  );
}

function honest(models: string[]): HTMLElement {
  const limits: Child[][] = [
    [
      el('strong', {}, 'No token streaming. '),
      'A read that waits returns at each step of the run, so progress arrives step by step and not word by word.',
    ],
    ...(models.length === 1
      ? [
          [
            el('strong', {}, 'One model. '),
            'The model offered now is ',
            el('code', {}, models[0] ?? ''),
            '.',
          ],
        ]
      : []),
    [
      el('strong', {}, 'No automatic second try. '),
      'A run is started at most once, because its work may have had effects already. When one is lost it ends as failed, and you decide whether to start again.',
    ],
    [
      el('strong', {}, 'Not an archive. '),
      'Finished runs may be deleted after a while. Keep the answers you need.',
    ],
  ];
  return el(
    'section',
    { class: 'plain' },
    el('h2', {}, 'What it does not do'),
    el('ul', { class: 'limits' }, ...limits.map((parts) => el('li', {}, ...parts))),
  );
}

function capabilityLabel(id: string): HTMLElement {
  return el(
    'p',
    { class: 'capability-label' },
    svg(
      'svg',
      { width: 52, height: 24, viewBox: '0 0 52 24', 'aria-hidden': 'true' },
      svg('path', {
        d: 'M5 12h7c6 0 6-7 12-7h4c6 0 6 7 12 7h7M12 12c6 0 6 7 12 7h4c6 0 6-7 12-7',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
      }),
      svg('circle', { cx: 5, cy: 12, r: 4, fill: 'currentColor' }),
      svg('circle', { cx: 26, cy: 5, r: 4, fill: 'currentColor' }),
      svg('circle', { cx: 26, cy: 19, r: 4, fill: 'var(--highlight)' }),
      svg('circle', { cx: 47, cy: 12, r: 4, fill: 'currentColor' }),
    ),
    id,
  );
}

export function landing(title: string, rates?: ISupplyCatalog | null): HTMLElement {
  const described = state.capabilities.find((capability) => landingOf(capability));
  const main = described ?? state.capabilities[0];
  const words = (described && landingOf(described)) ?? plain(title);
  const points = [...words.points, ...(main ? platformPoints(main.id) : [])];
  const { signedIn, signIn, signUp } = state.session;
  return el(
    'article',
    { class: 'landing' },
    el(
      'section',
      { class: 'hero' },
      el(
        'header',
        {},
        main ? capabilityLabel(main.id) : null,
        el('h1', {}, words.headline),
        el('p', { class: 'lead' }, words.lead),
        el(
          'nav',
          { class: 'row', attrs: { 'aria-label': 'Get started' } },
          signedIn
            ? link('#/projects', 'Your projects', 'button')
            : signUp
              ? link('#/sign-up', 'Get started', 'button')
              : signIn
                ? link('#/sign-in', 'Sign in', 'button')
                : null,
          link('#/docs', 'Read the guide', 'button secondary'),
        ),
        signUp && links.offer.title ? link('#/plan', links.offer.title, 'offer-link') : null,
      ),
      words.exchange.length
        ? el(
            'aside',
            { class: 'exchange', attrs: { 'aria-label': 'API example' } },
            ...codeBlocks(words.exchange),
          )
        : null,
    ),
    ...points.map((point) =>
      el(
        'section',
        { class: 'point' },
        el('header', {}, el('h2', {}, point.title), ...passage({ ...point, code: [] })),
        point.code.length ? el('div', { class: 'exchange' }, ...codeBlocks(point.code)) : null,
      ),
    ),
    offer(main?.unit ?? 'unit'),
    rates && pricingSection(rates),
    links.showcases.length > 0
      ? el(
          'section',
          { class: 'plain' },
          el('h2', {}, 'Built on it'),
          el(
            'div',
            { class: 'showcases' },
            ...links.showcases.map((built) =>
              el(
                'div',
                {},
                el('p', {}, el('strong', {}, built.title)),
                el('p', {}, built.text),
                el('p', {}, external(built.url, `Open ${built.title}`)),
              ),
            ),
          ),
        )
      : null,
    honest(modelsOf(main)),
  );
}
