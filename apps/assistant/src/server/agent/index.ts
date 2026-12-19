/** The agent's words: what a run is told, how its tools are carried out, and how its answer is read. */
import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IFeature, ITool } from '../person/feature';
import type { IAgent, IHost, IPorts } from '../person/ports';
import { readAnswer } from './answer';
import { createCarryOut } from './carry-out';
import { claims } from './claims';
import { createCompose } from './compose';
import { promises } from './promises';
import { createRefs } from './refs';

export function createAgent(
  core: ICore,
  ports: IPorts,
  host: IHost,
  tools: () => readonly ITool[],
) {
  const port: IAgent = {
    compose: createCompose(core, ports, tools),
    refs: createRefs,
    carryOut: createCarryOut(core, ports, host, tools),
    doing: (name) => tools().find((tool) => tool.name === name)?.doing,
    read: (text, refs, known) => readAnswer(text, refs, known, ports.profile.get().callMe),
    promises,
    claims: (text, { refused }) =>
      claims(text, {
        refused,
        entries: ports.agenda.open(LIMITS.entries).map(({ title }) => title),
        memories: ports.memory.views().map((memory) => memory.text),
      }),
  };
  const feature: IFeature = { name: 'agent' };
  return { port, feature };
}
