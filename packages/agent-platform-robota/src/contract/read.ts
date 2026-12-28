/**
 * Reads a run as the platform shows it. A run's steps, action and usage detail are its capability's own
 * and reach a caller unchecked, so what is not as `agent.run@1` gives it is left out here.
 */
import { TERMINAL_RUN_STATUSES, type IRunView } from '@robota-sdk/agent-platform/client';

import { validBrowserCapture } from './browser.js';
import {
  BROWSER_TOOL_NAMES,
  READ_PAGE,
  WEB_SEARCH,
  WEATHER_FORECAST,
  WEATHER_OBSERVATION,
  type IAgentRunResult,
  type IAgentToolCall,
  type IWebSource,
  type TAgentStep,
} from './agent-run.js';

/** A run of this capability as the platform shows it. */
export type TAgentRun = IRunView<IAgentRunResult>;

type TFields = Record<string, unknown>;
const fieldsOf = (value: unknown): TFields =>
  typeof value === 'object' && value !== null ? (value as TFields) : {};
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const isOver = ({ status }: Pick<IRunView, 'status'>): boolean =>
  TERMINAL_RUN_STATUSES.includes(status);

function stepOf(value: unknown): TAgentStep[] {
  const { capture, ...step } = fieldsOf(value);
  const { type, id, name, text, output } = step;
  if (type === 'message') return typeof text === 'string' ? [{ ...step, type, text }] : [];
  if (typeof id !== 'string' || typeof name !== 'string') return [];
  if (type === 'tool_call')
    return [{ ...step, type, id, name, arguments: fieldsOf(step['arguments']) }];
  if (type !== 'tool_result' || typeof output !== 'string') return [];
  const view =
    BROWSER_TOOL_NAMES.includes(name) &&
    (step.isError === undefined || step.isError === false) &&
    step.server === undefined &&
    validBrowserCapture(capture)
      ? { capture }
      : {};
  return [{ ...step, type, id, name, output, ...view }];
}

/** What it did so far, in order. */
export const stepsOf = ({ steps }: Pick<IRunView, 'steps'>): TAgentStep[] =>
  listOf(steps).flatMap(stepOf);

/** The calls it waits for its caller to answer, under the id of the action; `undefined` when it does not wait. */
export function askedOf({
  action,
}: Pick<IRunView, 'action'>): { id: string; toolCalls: IAgentToolCall[] } | undefined {
  if (!action) return undefined;
  return {
    id: action.id,
    toolCalls: listOf(fieldsOf(action.request)['toolCalls']) as IAgentToolCall[],
  };
}

/** Each source URL once, starting with weather reports and pages the agent read. */
export function sourcesOf(run: Pick<IRunView, 'steps'>): IWebSource[] {
  const found = new Map<string, IWebSource>();
  const steps = stepsOf(run);
  for (const tool of [
    WEATHER_OBSERVATION,
    WEATHER_FORECAST,
    READ_PAGE,
    ...BROWSER_TOOL_NAMES,
    WEB_SEARCH,
  ])
    for (const step of steps) {
      if (step.type !== 'tool_result' || step.name !== tool) continue;
      for (const source of listOf(step.sources)) {
        const { title, url } = fieldsOf(source);
        if (typeof url === 'string' && !found.has(url))
          found.set(url, { title: typeof title === 'string' ? title : '', url });
      }
    }
  return [...found.values()];
}

export interface IAgentRunUse {
  units: number;
  /** Searches of the web, which no unit counts. */
  searches: number;
}

const amount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.ceil(value) : undefined;

/** What it used so far; `undefined` when the platform does not say. */
export function useOf({ usage }: Pick<IRunView, 'usage'>): IAgentRunUse | undefined {
  const { units, detail } = fieldsOf(usage);
  const used = amount(units);
  if (used === undefined) return undefined;
  return { units: used, searches: amount(fieldsOf(detail)['webSearches']) ?? 0 };
}
