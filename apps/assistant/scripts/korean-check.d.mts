import type { PlatformClient } from '@robota-sdk/agent-platform/client';
import type * as contract from '@robota-sdk/agent-platform-robota/contract';

import type { ICore } from '../src/server/person/core';
import type { IPorts } from '../src/server/person/ports';

interface ICall {
  name: string;
  arguments: Record<string, unknown>;
}

/** A call of a tool; of its arguments only those that matter, each as `matches` takes it. */
interface IWantedCall {
  tool: string;
  args?: object;
}

/** What must and must not come of a conversation. */
export interface IWanted {
  calls?: IWantedCall[];
  noCalls?: (string | IWantedCall)[];
  /** Of each list one has to be said. */
  says?: string[][];
  never?: string[];
  neverLike?: string[];
  longest?: number;
  /** The answer has to name a memory it rests on. */
  used?: boolean;
  /** `polite` when it is not there. */
  speech?: string;
}

/** What stands there before the conversation begins. */
export interface IPrepared {
  name: string;
  speech?: string;
  now?: string;
  entries?: object[];
  memories?: object[];
  history?: { who: string; text: string }[];
}

export interface ICase extends IWanted, IPrepared {
  about: string;
  say: string;
  searches?: number;
  reading?: string;
  web?: { title: string; url: string; text: string }[];
}

/** What holds for every conversation of a set. */
export interface IManner {
  now: string;
  callMe: string;
  longest: number;
  never: Record<'all' | 'polite' | 'casual', string[]>;
  neverLike: string[];
  endsNever: string[];
}

export interface ISeen {
  status: string;
  calls: ICall[];
  text: string;
  used: string[];
}

export interface IDesk {
  core: ICore;
  ports: IPorts;
}

export interface IOpening extends IDesk {
  world: { now: number };
  request(route: string, input: { body: unknown }): Promise<{ status: number }>;
}

export interface ISum {
  passed: number;
  failed: number;
  /** How many were asked once more. */
  again: number;
  left: number;
  units: number;
  usd: number;
  /** Why the rest was not run. */
  stopped: string | undefined;
}

export function matches(wanted: unknown, given: unknown): boolean;
export function judge(one: IWanted, seen: ISeen, manner: IManner): string[];
export function openDesk(
  stage: (options: { now: string }) => IOpening,
  one: IPrepared,
  manner: IManner,
): Promise<IDesk>;
export function runSet(set: {
  cases: readonly ICase[];
  manner: IManner;
  open: (one: ICase) => Promise<IDesk>;
  platform: Pick<PlatformClient, 'runToCompletion' | 'getRun' | 'deleteRun'>;
  contract: Pick<
    typeof contract,
    | 'askedOf'
    | 'answerWith'
    | 'startAgentRun'
    | 'isOver'
    | 'webLookupTools'
    | 'forecastTool'
    | 'observationTool'
    | 'fortuneTool'
    | 'DAILY_FORTUNE'
    | 'WEATHER_FORECAST'
    | 'WEATHER_OBSERVATION'
  >;
  limitUsd: number;
  usdPerMillion: number;
  print: (line: string) => void;
  answerOf?: (run: contract.TAgentRun) => string;
  lanes?: number;
}): Promise<ISum>;
