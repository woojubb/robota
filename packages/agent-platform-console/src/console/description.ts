/**
 * A deployment may provide a guide and landing page alongside each capability description.
 * Parse only well-formed fields because the server and browser can upgrade independently.
 */
import type { ICapabilityView, ILimits } from '@robota-sdk/agent-platform/client';
import { asWords, shellQuote } from './format.js';

export const LANGUAGES = ['bash', 'javascript', 'python', 'json'] as const;
export type TLanguage = (typeof LANGUAGES)[number];

/** In `source`, `{{api}}` stands for the deployment's API address and `{{key}}` for a project key. */
export interface ICode {
  title?: string;
  language: TLanguage;
  source: string;
}
/** Text is plain; a blank line starts a paragraph and backticks mark code. */
interface ICapabilityPassage {
  title: string;
  text: string;
  code?: ICode[];
}
export interface ICapabilityGuide {
  title: string;
  intro: string;
  steps: ICapabilityPassage[];
}
export interface ICapabilityLanding {
  headline: string;
  lead: string;
  exchange: ICode[];
  points: ICapabilityPassage[];
}

/** The reader normalizes omitted examples to an empty list for the renderer. */
export type IPassage = Required<ICapabilityPassage>;
interface IGuide extends ICapabilityGuide {
  steps: IPassage[];
}
export interface ILanding extends ICapabilityLanding {
  points: IPassage[];
}

type TFields = Record<string, unknown>;
const isFields = (value: unknown): value is TFields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): TFields[] => (Array.isArray(value) ? value.filter(isFields) : []);
const hasText = <K extends string>(
  value: TFields,
  ...keys: K[]
): value is TFields & Record<K, string> => keys.every((key) => typeof value[key] === 'string');

const codeOf = (value: unknown): ICode[] =>
  list(value).flatMap((code) =>
    hasText(code, 'source', 'language') && (LANGUAGES as readonly string[]).includes(code.language)
      ? [
          {
            language: code.language as TLanguage,
            source: code.source,
            ...(typeof code.title === 'string' ? { title: code.title } : {}),
          },
        ]
      : [],
  );
const passagesOf = (value: unknown): IPassage[] =>
  list(value).flatMap((entry) =>
    hasText(entry, 'title', 'text')
      ? [{ title: entry.title, text: entry.text, code: codeOf(entry.code) }]
      : [],
  );

export function guideOf(capability: ICapabilityView): IGuide | undefined {
  const guide = capability.detail.guide;
  if (!isFields(guide) || !hasText(guide, 'title', 'intro')) return undefined;
  return {
    title: guide.title,
    intro: guide.intro,
    steps: passagesOf(guide.steps),
  };
}

export function landingOf(capability: ICapabilityView): ILanding | undefined {
  const landing = capability.detail.landing;
  if (!isFields(landing) || !hasText(landing, 'headline', 'lead')) return undefined;
  return {
    headline: landing.headline,
    lead: landing.lead,
    exchange: codeOf(landing.exchange),
    points: passagesOf(landing.points),
  };
}

export const modelsOf = (capability: ICapabilityView | undefined): string[] => {
  const models = capability?.detail.models;
  return Array.isArray(models)
    ? models.filter((model): model is string => typeof model === 'string')
    : [];
};

/** The capability's numeric bounds, such as `maxInputChars`, as words and numbers. */
export const boundsOf = (capability: ICapabilityView): [string, number][] =>
  Object.entries(capability.detail).flatMap(([key, value]) =>
    /^max[A-Z]/.test(key) && typeof value === 'number' ? [[asWords(key), value]] : [],
  );

/** One amount a deployment offers, as its page shows it. */
export interface IOfferItem {
  label: string;
  value: string;
  note?: string;
}

/** A list that the host wrote into the page; empty where it wrote none or is malformed. */
function listIn(written: string): TFields[] {
  try {
    return list(JSON.parse(written));
  } catch {
    return [];
  }
}

export interface IShowcase {
  title: string;
  text: string;
  /** An https address, which the host checked. */
  url: string;
}

/** What was built on the deployment. */
export const showcasesOf = (written: string): IShowcase[] =>
  listIn(written).flatMap((item) =>
    hasText(item, 'title', 'text', 'url')
      ? [{ title: item.title, text: item.text, url: item.url }]
      : [],
  );

/** The amounts of a deployment's offer. */
export function offerItemsOf(written: string): IOfferItem[] {
  return listIn(written).flatMap((item) =>
    hasText(item, 'label', 'value')
      ? [
          {
            label: item.label,
            value: item.value,
            ...(typeof item.note === 'string' ? { note: item.note } : {}),
          },
        ]
      : [],
  );
}

/** The limits a member's project gets, where a view this deployment sent states them. */
export function memberLimitsOf(...views: unknown[]): ILimits | undefined {
  for (const view of views) {
    const limits = isFields(view) ? view.memberLimits : undefined;
    if (
      isFields(limits) &&
      typeof limits.maxConcurrentRuns === 'number' &&
      typeof limits.dailyUnitLimit === 'number'
    )
      return limits as unknown as ILimits;
  }
  return undefined;
}

export const KEY_PLACEHOLDER = '$ROBOTA_API_KEY';

export const fill = (source: string, api: string, key: string = KEY_PLACEHOLDER): string =>
  source.replaceAll('{{api}}', () => api).replaceAll('{{key}}', () => key);

/**
 * The command that submits a request, for a shell: what the playground sends, or an example. It leaves
 * the id it made in `RUN`, as a capability's own commands do, for the command that reads the run.
 */
export const submitCommand = (body: {
  capability: string;
  request: unknown;
  previousRunId?: string;
}): string =>
  `RUN="run-$(date +%s)"

curl -X PUT "{{api}}/v1/runs/$RUN" \\
  -H "Authorization: Bearer {{key}}" \\
  -H "Content-Type: application/json" \\
  -d ${shellQuote(JSON.stringify(body, null, 2))}`;

/** The first command a newcomer runs: the capability's own when its guide has one, else its example. */
export function firstCommand(capability: ICapabilityView): string {
  const own = guideOf(capability)
    ?.steps.flatMap((step) => step.code)
    .find((code) => code.language === 'bash');
  return (
    own?.source ??
    submitCommand({ capability: capability.id, request: capability.detail.example ?? {} })
  );
}

/** A name for a capability that is safe in an address and an element id. */
export const slugOf = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]+/g, '-');
