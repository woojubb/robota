/**
 * What a visitor sees first. The words about what runs here come from the capability that describes
 * itself for a landing page; the console adds what the platform does for every capability.
 */
import { codeBlocks, inline, passage } from '../code.js';
import {
  landingOf,
  modelsOf,
  submitCommand,
  type ILanding,
  type IPassage,
} from '../description.js';
import { el, external, link, type Child } from '../dom.js';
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

function offer(capability: string, unit: string): HTMLElement {
  const limits = state.memberLimits;
  return el(
    'section',
    { class: 'plain' },
    el('h2', {}, 'Free during the beta'),
    el(
      'div',
      {},
      limits
        ? el(
            'dl',
            { class: 'numbers' },
            el('dt', {}, 'per project and day, for each capability'),
            el('dd', {}, count(limits.dailyUnitLimit, unit)),
            el('dt', {}, 'per project'),
            el('dd', {}, `${count(limits.maxConcurrentRuns, 'run')} at a time`),
          )
        : null,
      el(
        'p',
        {},
        limits
          ? 'There is nothing to pay and no card to enter. The daily allowance resets at 00:00 UTC.'
          : 'There is nothing to pay and no card to enter. Each project has a daily allowance and a number of runs at a time. Its page shows both, and what is left today.',
      ),
      el(
        'p',
        { class: 'muted' },
        ...inline(
          `Free capacity is shared. On a busy day a new run of \`${capability}\` can be refused until 00:00 UTC; nothing is started and nothing is counted.`,
        ),
      ),
    ),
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

export function landing(title: string): HTMLElement {
  const described = state.capabilities.find((capability) => landingOf(capability));
  const main = described ?? state.capabilities[0];
  const words = (described && landingOf(described)) ?? plain(title);
  const points = [...words.points, ...(main ? platformPoints(main.id) : [])];
  const { signIn, signUp } = state.session;
  const { showcase } = links;
  return el(
    'div',
    { class: 'landing' },
    el(
      'section',
      { class: 'hero' },
      el(
        'div',
        {},
        el('h1', {}, words.headline),
        el('p', { class: 'lead' }, words.lead),
        el(
          'div',
          { class: 'row' },
          signUp
            ? link('#/sign-up', 'Get started', 'button')
            : signIn
              ? link('#/sign-in', 'Sign in', 'button')
              : null,
          link('#/docs', 'Read the guide', 'button secondary'),
        ),
      ),
      el('div', { class: 'exchange' }, ...codeBlocks(words.exchange)),
    ),
    ...points.map((point) =>
      el(
        'section',
        { class: 'point' },
        el('div', {}, el('h2', {}, point.title), ...passage({ ...point, code: [] })),
        el('div', { class: 'exchange' }, ...codeBlocks(point.code)),
      ),
    ),
    signUp && main ? offer(main.id, main.unit) : null,
    showcase.title && showcase.url
      ? el(
          'section',
          { class: 'plain' },
          el('h2', {}, 'Built on it'),
          el(
            'div',
            {},
            el('p', {}, el('strong', {}, showcase.title)),
            showcase.text ? el('p', {}, showcase.text) : null,
            el('p', {}, external(showcase.url, `Open ${showcase.title}`)),
          ),
        )
      : null,
    honest(modelsOf(main)),
  );
}
