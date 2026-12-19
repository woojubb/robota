/** Reads a run as the platform shows it: what it said, where it looked, what it is doing, what it used. */
import { cut, oneLine, visible, type IPlatformRun, type TRunStatus } from '@robota-sdk/service-kit';

import type { TDoing, TErrorCode } from '../../shared/contract';
import type { TToolDoing } from '../person/feature';

interface IStep {
  type?: unknown;
  id?: unknown;
  name?: unknown;
  text?: unknown;
  arguments?: { query?: unknown };
  isError?: unknown;
  sources?: unknown;
}
export interface ISource {
  title: string;
  url: string;
}
export interface IUse {
  units: number;
  searches: number;
}

const MAX_SOURCES = 8;
const TITLE_CHARS = 200;
const URL_CHARS = 2_000;
const QUERY_CHARS = 200;
/** The platform's own tools; a page that was read says more than a list of results. */
const SEARCH = 'web_search';
const READ = 'read_page';
const OVER: readonly TRunStatus[] = ['succeeded', 'failed', 'cancelled'];

export const isOver = (run: IPlatformRun): boolean => OVER.includes(run.status);

export function stepsOf(run: IPlatformRun): IStep[] {
  const steps: unknown[] = Array.isArray(run.steps) ? run.steps : [];
  return steps.filter((step): step is IStep => typeof step === 'object' && step !== null);
}

const ofWeb = (step: IStep): boolean => step.name === SEARCH || step.name === READ;

const textsOf = (steps: readonly IStep[]): string =>
  steps
    .flatMap(({ type, text }) =>
      type === 'message' && typeof text === 'string' && text.trim() !== '' ? [text.trim()] : [],
    )
    .join('\n\n');

/**
 * What it wrote once its tools were done. Models announce what they are about to do and then say it again
 * as done; what stands beside the calls counts only when nothing follows them.
 */
export function answerOf(run: IPlatformRun): string {
  const steps = stepsOf(run);
  const lastUse = steps.findLastIndex(({ type }) => type === 'tool_call' || type === 'tool_result');
  return textsOf(steps.slice(lastUse + 1)) || textsOf(steps);
}

function sourceOf(value: unknown): ISource | undefined {
  const { title, url } = (value ?? {}) as Record<string, unknown>;
  if (typeof url !== 'string' || url.length > URL_CHARS || !URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') return undefined;
  const name = typeof title === 'string' ? cut(oneLine(visible(title)), TITLE_CHARS) : '';
  return { title: name || hostname, url };
}

/** Everything it found on the web: the pages it read, then what its searches gave, each address once. */
export function foundBy(run: IPlatformRun): ISource[] {
  const found = new Map<string, ISource>();
  for (const tool of [READ, SEARCH])
    for (const step of stepsOf(run)) {
      if (step.type !== 'tool_result' || step.name !== tool || !Array.isArray(step.sources))
        continue;
      for (const source of step.sources.flatMap((value) => sourceOf(value) ?? []))
        if (!found.has(source.url)) found.set(source.url, source);
    }
  return [...found.values()];
}

/** Where the answer comes from, as many as the page shows. */
export const sourcesOf = (run: IPlatformRun): ISource[] => foundBy(run).slice(0, MAX_SOURCES);

/** The addresses in somebody's words: as they stand there, and without what a sentence puts behind them. */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s<>"]+/giu)].flatMap(([whole]) => {
    const [plain = whole] = /^[\x21-\x7e]+/u.exec(whole) ?? [];
    return [...new Set([whole, plain].flatMap((one) => [one, one.replace(/[).,;:!?'\]]+$/u, '')]))];
  });
}

/** It has read something from the web. */
export const readsWeb = (run: IPlatformRun): boolean =>
  stepsOf(run).some((step) => step.type === 'tool_result' && ofWeb(step) && step.isError !== true);

/** `own` knows what the app's own tools are doing. */
export function doingOf(
  run: IPlatformRun,
  own: (tool: string) => TToolDoing | undefined,
): { doing: TDoing; query?: string } {
  const steps = stepsOf(run);
  const answered = new Set(steps.flatMap(({ type, id }) => (type === 'tool_result' ? [id] : [])));
  const open = steps.filter(({ type, id }) => type === 'tool_call' && !answered.has(id));
  const web = open.find(ofWeb);
  if (web?.name === READ) return { doing: 'reading' };
  if (web) {
    const query = web.arguments?.query;
    return {
      doing: 'searching',
      ...(typeof query === 'string' ? { query: cut(oneLine(query), QUERY_CHARS) } : {}),
    };
  }
  return { doing: open.map(({ name }) => own(String(name))).findLast(Boolean) ?? 'thinking' };
}

const amount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.ceil(value) : undefined;

/** `undefined`: the platform does not say. */
export function useOf(run: IPlatformRun): IUse | undefined {
  const { units, detail } = (run.usage ?? {}) as { units?: unknown; detail?: unknown };
  const used = amount(units);
  if (used === undefined) return undefined;
  return {
    units: used,
    searches: amount((detail as { webSearches?: unknown } | undefined)?.webSearches) ?? 0,
  };
}

export const failureOf = (run: IPlatformRun): TErrorCode =>
  /\/unit-limit$/u.test(run.error?.reason ?? '') ? 'service_daily_limit' : 'unavailable';

/** It ended because nobody was there to run or to answer it, and not because of what it was asked. */
export const wasLeftAlone = (run: IPlatformRun): boolean =>
  run.status === 'failed' && (run.error?.code === 'unavailable' || run.error?.code === 'expired');
