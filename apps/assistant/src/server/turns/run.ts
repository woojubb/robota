/** Reads a run as the platform shows it: where it looked, what it is doing, what it used. */
import {
  READ_PAGE,
  WEATHER_FORECAST,
  WEATHER_OBSERVATION,
  WEB_SEARCH,
  sourcesOf,
  stepsOf,
  type IWebSource,
  type TAgentRun,
  type TAgentStep,
} from '@robota-sdk/agent-platform-robota/contract';
import { cut, oneLine, visible } from '@robota-sdk/service-kit';

import type { TDoing, TErrorCode } from '../../shared/contract';
import type { TToolDoing } from '../person/feature';
import { isBrowserTool } from './browser';

const MAX_SOURCES = 8;
const TITLE_CHARS = 200;
const URL_CHARS = 2_000;
const QUERY_CHARS = 200;

type TCall = Exclude<TAgentStep, { type: 'message' }>;
/** The platform's own tools; a page that was read says more than a list of results. */
const ofWeb = ({ name }: TCall): boolean =>
  isBrowserTool(name) ||
  name === WEB_SEARCH ||
  name === READ_PAGE ||
  name === WEATHER_FORECAST ||
  name === WEATHER_OBSERVATION;
const ofExternal = (
  step: TAgentStep,
): step is Extract<TAgentStep, { type: 'tool_result' }> & { server: string } =>
  step.type === 'tool_result' && step.server !== undefined;

/** As the page may show it: an address one can open, and a title on one line. */
function shown({ title, url }: IWebSource): IWebSource[] {
  if (url.length > URL_CHARS || !URL.canParse(url)) return [];
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') return [];
  return [{ title: cut(oneLine(visible(title)), TITLE_CHARS) || hostname, url }];
}

/** Everything it found on the web: the pages it read, then what its searches gave. */
export function foundBy(run: TAgentRun, submitted = ''): IWebSource[] {
  const web = sourcesOf(run).flatMap(shown);
  let servers: { name: string; url: string }[] = [];
  try {
    const body = JSON.parse(submitted) as { request?: { mcpServers?: { name: string; url: string }[] } };
    servers = body.request?.mcpServers ?? [];
  } catch {
    // A stored request from an older turn need not have this shape.
  }
  const used = new Set(stepsOf(run).filter(ofExternal).filter((step) => step.isError !== true)
    .map((step) => step.server));
  const remote = servers.flatMap(({ name, url }) =>
    used.has(name) ? shown({ title: name, url }) : [],
  );
  return [...web, ...remote];
}

/** Where the answer comes from, as many as the page shows. */
export const shownSources = (run: TAgentRun, submitted = ''): IWebSource[] =>
  foundBy(run, submitted).slice(0, MAX_SOURCES);

/** The addresses in somebody's words: as they stand there, and without what a sentence puts behind them. */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s<>"]+/giu)].flatMap(([whole]) => {
    const [plain = whole] = /^[\x21-\x7e]+/u.exec(whole) ?? [];
    return [...new Set([whole, plain].flatMap((one) => [one, one.replace(/[).,;:!?'\]]+$/u, '')]))];
  });
}

/** It has read data from a source outside this person's object. */
export const readsWeb = (run: TAgentRun): boolean =>
  stepsOf(run).some(
    (step) =>
      (step.type === 'tool_result' && ofWeb(step) && step.isError !== true) ||
      ofExternal(step) ||
      (step.type === 'tool_result' && /^(companion|personal)_/u.test(step.name)),
  );

/** `own` knows what the app's own tools are doing. */
export function doingOf(
  run: TAgentRun,
  own: (tool: string) => TToolDoing | undefined,
): { doing: TDoing; query?: string } {
  const steps = stepsOf(run);
  const answered = new Set(steps.flatMap((step) => (step.type === 'tool_result' ? [step.id] : [])));
  const open = steps.flatMap((step) =>
    step.type === 'tool_call' && !answered.has(step.id) ? [step] : [],
  );
  const web = open.find(ofWeb);
  if (open.some(({ name }) => /^(companion|personal)_/u.test(name))) return { doing: 'reading' };
  if (
    (web && isBrowserTool(web.name)) ||
    web?.name === READ_PAGE ||
    web?.name === WEATHER_FORECAST ||
    web?.name === WEATHER_OBSERVATION
  )
    return { doing: 'reading' };
  if (web) {
    const { query } = web.arguments;
    return {
      doing: 'searching',
      ...(typeof query === 'string' ? { query: cut(oneLine(query), QUERY_CHARS) } : {}),
    };
  }
  return { doing: open.map(({ name }) => own(name)).findLast(Boolean) ?? 'thinking' };
}

export const failureOf = (run: TAgentRun): TErrorCode =>
  /\/unit-limit$/u.test(run.error?.reason ?? '') ? 'service_daily_limit' : 'unavailable';

/** It ended because nobody was there to run or to answer it, and not because of what it was asked. */
export const wasLeftAlone = (run: TAgentRun): boolean =>
  run.status === 'failed' && (run.error?.code === 'unavailable' || run.error?.code === 'expired');
