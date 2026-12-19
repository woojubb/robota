/** A person's object without its runtime: the parts, put together over one database. */
import type { ISql } from '@robota-sdk/service-kit';

import { createActions } from '../actions';
import { createAgenda } from '../agenda';
import { createAgent } from '../agent';
import { createData } from '../data';
import { createDelivery } from '../delivery';
import { createMemory } from '../memory';
import { createOwn } from '../own';
import { createProfile, type IOpening } from '../profile';
import { createThread } from '../thread';
import { createTurns } from '../turns';
import { createCore, type ICoreHandle, type IRuntime } from './core';
import type { IFeature } from './feature';
import type { IHost, IPorts } from './ports';
import { createRouter, refusalBody, type IPersonAnswer, type IPersonRequest } from './routes';
import { bringUp, hasTables } from './schema';

export interface IPerson {
  /** Makes the tables and what stands in them at first; again it changes nothing. */
  open(opening: IOpening): { isNew: boolean };
  request(request: IPersonRequest): Promise<IPersonAnswer>;
  wake(): void;
  sessionEnded(session: string): void;
  /** Ends everything under way and takes the person's runs off the platform. False: ask again. */
  leave(): Promise<boolean>;
}

/** For tests: the whole of it, with the parts reachable. */
export interface IPersonParts extends IPerson {
  core: ICoreHandle;
  ports: IPorts;
  features: readonly IFeature[];
}

export function createPerson(sql: ISql, runtime: IRuntime, host: IHost): IPersonParts {
  const core = createCore(sql, runtime);
  // The parts ask each other only when something happens, so each finds the others filled in by then.
  const ports = {} as IPorts;
  const thread = createThread(core, ports, host);
  const turns = createTurns(core, ports, host);
  const own = createOwn(core, ports, host);
  const agenda = createAgenda(core, ports, host);
  const memory = createMemory(core, ports, host);
  const actions = createActions(core, ports, host);
  const delivery = createDelivery(core, ports, host);
  const profile = createProfile(core, ports, host);
  // In the order in which due work is done: what the person set a time for comes first.
  const features: IFeature[] = [
    profile.feature,
    thread.feature,
    agenda.feature,
    delivery.feature,
    actions.feature,
    own.feature,
    turns.feature,
    memory.feature,
  ];
  const agent = createAgent(core, ports, host, () => features.flatMap((part) => part.tools ?? []));
  const data = createData(core, ports, host, () => features);
  features.push(agent.feature, data.feature);
  Object.assign(ports, {
    thread: thread.port,
    turns: turns.port,
    own: own.port,
    agenda: agenda.port,
    memory: memory.port,
    actions: actions.port,
    delivery: delivery.port,
    profile: profile.port,
    agent: agent.port,
  } satisfies IPorts);
  core.attach(features);
  const route = createRouter(features, runtime.log);
  if (hasTables(sql)) bringUp(sql, features);

  return {
    core,
    ports,
    features,
    open(opening) {
      bringUp(sql, features);
      return core.change(() => profile.open(opening));
    },
    request(request) {
      if (!hasTables(sql))
        return Promise.resolve({ status: 503, body: refusalBody('unavailable') });
      return route(request);
    },
    wake() {
      if (hasTables(sql)) core.wake();
    },
    sessionEnded(session) {
      if (hasTables(sql)) delivery.port.sessionEnded(session);
    },
    leave: () => (hasTables(sql) ? data.leave() : Promise.resolve(true)),
  };
}
