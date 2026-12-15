/**
 * What a session starts with, decided from what its provider offers and from nothing else: the
 * provider's `executionCapabilities`, read once here, and never its type or name.
 *
 * What the product turns on by default or a preset bundles is withheld when the provider lacks the
 * capability it needs, and the person is told once, naming everything withheld. What the person
 * named in a flag or a setting is refused at start, naming that flag or setting and the missing
 * capability, so a request is never quietly dropped. Session assembly withholds nothing by itself;
 * this is the one place the decision is made.
 */

import { ExecutionCapabilityError, executionCapabilities } from '@robota-sdk/agent-core';

import type { TExecutionProvider } from '@robota-sdk/agent-core';
import type { ICommandModule, TEffortSelection } from '@robota-sdk/agent-framework';
import type { IEffortRequest } from './effort-resolution.js';
import type { IMemorySessionOptions } from './memory-enablement.js';

export interface ISessionCapabilityInput {
  readonly provider: TExecutionProvider;
  /** The command modules the product would offer. */
  readonly commandModules: readonly ICommandModule[];
  /** The memory options the settings and flags resolved to. */
  readonly memory: IMemorySessionOptions;
  /** The effort someone chose, or the preset bundles; absent when none was given. */
  readonly effort: IEffortRequest | undefined;
  /** The active preset's parallel-subagents choice. */
  readonly parallelSubagents: boolean | undefined;
  /** What named an advisor (a flag or a setting), when one was asked for. */
  readonly advisorOrigin: string | undefined;
  /** The merged `autoCompactThreshold` setting as written. */
  readonly autoCompactThreshold: unknown;
}

export interface ISessionCapabilities {
  readonly commandModules: readonly ICommandModule[];
  readonly memory: IMemorySessionOptions;
  /** The effort the session starts with: none when the provider takes no request options. */
  readonly effort: TEffortSelection | undefined;
  readonly enableParallelSubagents: boolean | undefined;
  /** One line naming everything withheld, absent when nothing was. */
  readonly notice?: string;
}

function joinList(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function needsRuntime(module: ICommandModule): boolean {
  return module.sessionRequirements?.includes('runtime') === true;
}

/**
 * Composes the session's modules, memory, effort, compaction and parallel subagents from the
 * provider's capabilities, or throws the refusal of something the person explicitly asked for.
 */
export function composeSessionCapabilities(input: ISessionCapabilityInput): ISessionCapabilities {
  const { provider } = input;
  const offers = executionCapabilities(provider);
  const refuse = (request: string, capability: 'modelRequests' | 'requestOptions' | 'compaction') =>
    new ExecutionCapabilityError(provider.name, capability, request);
  const withheld: string[] = [];

  // Explicit requests first: nothing is withheld for a run that is about to be refused.
  if (input.advisorOrigin !== undefined && !offers.modelRequests)
    throw refuse(`an advisor (${input.advisorOrigin})`, 'modelRequests');
  if (typeof input.autoCompactThreshold === 'number' && !offers.compaction)
    throw refuse(
      `an automatic compaction threshold (the "autoCompactThreshold" setting)`,
      'compaction',
    );
  const { effort } = input;
  if (
    effort !== undefined &&
    effort.value !== 'auto' &&
    effort.source !== 'preset' &&
    !offers.requestOptions
  )
    throw refuse(`effort ${effort.value} (${effort.origin})`, 'requestOptions');

  const runtimeModules = offers.modelRequests ? [] : input.commandModules.filter(needsRuntime);
  withheld.push(
    ...runtimeModules.flatMap((module) => module.systemCommands?.map((c) => `/${c.name}`) ?? []),
  );

  let { memory } = input;
  if (!offers.requestOptions && memory.recallMemory !== undefined) {
    const { recallMemory: _recall, ...kept } = memory;
    memory = kept;
    withheld.push('memory recall');
  }

  let startupEffort = effort?.value;
  if (!offers.requestOptions && effort !== undefined) {
    startupEffort = undefined;
    withheld.push(effort.value === 'auto' ? 'auto effort' : "the preset's effort");
  }

  // The session itself never compacts without the capability; naming it here tells the person.
  if (!offers.compaction && input.autoCompactThreshold !== false)
    withheld.push('automatic compaction');

  const withholdParallel = !offers.modelRequests && input.parallelSubagents === true;
  if (withholdParallel) withheld.push('parallel subagents');

  return {
    commandModules:
      runtimeModules.length === 0
        ? input.commandModules
        : input.commandModules.filter((module) => !needsRuntime(module)),
    memory,
    effort: startupEffort,
    enableParallelSubagents: withholdParallel ? undefined : input.parallelSubagents,
    ...(withheld.length === 0
      ? {}
      : {
          notice: `Starting without ${joinList(withheld)} because provider "${provider.name}" does not offer ${withheld.length === 1 ? 'it' : 'them'}.`,
        }),
  };
}
