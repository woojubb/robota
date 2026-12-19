/** The agent's words: what a run is told, the tools it has, and how its answer is read. */
import type { ICore } from '../person/core';
import type { IFeature, ITool } from '../person/feature';
import type { IAgent, IHost, IPorts } from '../person/ports';

export function createAgent(
  _core: ICore,
  _ports: IPorts,
  _host: IHost,
  _tools: () => readonly ITool[],
) {
  const port: IAgent = {
    compose: ({ words }) => ({
      request: { input: words },
      refs: '{}',
      units: 1_000,
      searches: 0,
    }),
    refs: (kept) => ({ id: () => undefined, ref: (_kind, id) => id, keep: () => kept }),
    carryOut: (calls) =>
      calls.map(({ id }) => ({
        toolCallId: id,
        output: 'no such tool',
        isError: true,
        entries: [],
        memories: [],
        actions: [],
      })),
    read: (text) => ({ text, used: [] }),
    promises: () => false,
  };
  const feature: IFeature = { name: 'agent' };
  return { port, feature };
}
