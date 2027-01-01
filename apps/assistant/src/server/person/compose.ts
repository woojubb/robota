/** A person's object without its runtime: the parts, put together over one database. */
import {
  bringObjectUp,
  createObjectCore,
  hasObjectTables,
  type IObjectRuntime,
  type ISql,
} from '@robota-sdk/service-kit';

import { ROUTES, type TRouteName } from '../../shared/contract';
import { createActions } from '../actions';
import { createAgenda } from '../agenda';
import { createAgent } from '../agent';
import { createConnections } from '../connections';
import { createCompanions } from '../companions';
import { createCompanionServices } from '../companions/services';
import { createControl } from '../control';
import { createData } from '../data';
import { createDelivery } from '../delivery';
import { createMemory } from '../memory';
import { createMcpApprovals } from '../mcp-approval';
import { createOwn } from '../own';
import { createProfile, type IOpening } from '../profile';
import { createThread } from '../thread';
import { createTurns } from '../turns';
import { LISTS, type ICoreHandle } from './core';
import type { IFeature } from './feature';
import type { IHost, IPorts } from './ports';
import { createRouter, refusalBody, type IPersonAnswer, type IPersonRequest } from './routes';
import { createUsage } from './usage';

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

export function createPerson(sql: ISql, runtime: IObjectRuntime, host: IHost): IPersonParts {
  const core = createObjectCore(sql, LISTS, runtime);
  // The parts ask each other only when something happens, so each finds the others filled in by then.
  const ports = {} as IPorts;
  const thread = createThread(core, ports, host);
  const turns = createTurns(core, ports, host);
  const control = createControl(core, host, thread.port.readingBirthAt);
  const own = createOwn(core, ports, host);
  const agenda = createAgenda(core, ports, host);
  const memory = createMemory(core, ports, host);
  const actions = createActions(core, ports, host);
  const connections = createConnections(core, ports, undefined, host.publicUrl);
  const companions = createCompanions(core, host, ports);
  const companionServices = createCompanionServices(core, ports, companions.authenticate);
  const mcpApprovals = createMcpApprovals(core, ports);
  const delivery = createDelivery(core, ports, host);
  const profile = createProfile(core, ports, host);
  const usage = createUsage(core, host, ports);
  // In the order in which due work is done: what the person set a time for comes first.
  const features: IFeature[] = [
    profile.feature,
    control.feature,
    thread.feature,
    agenda.feature,
    delivery.feature,
    actions.feature,
    connections.feature,
    companions.feature,
    companionServices.feature,
    mcpApprovals.feature,
    own.feature,
    turns.feature,
    memory.feature,
    usage.feature,
  ];
  const agent = createAgent(core, ports, host, () => features.flatMap((part) => part.tools ?? []));
  const data = createData(core, ports, host, () => features);
  features.push(agent.feature, data.feature);
  const handlers = {
    ...profile.feature.routes,
    ...control.feature.routes,
    ...thread.feature.routes,
    ...agenda.feature.routes,
    ...delivery.feature.routes,
    ...actions.feature.routes,
    ...connections.feature.routes,
    ...companions.feature.routes,
    ...companionServices.feature.routes,
    ...mcpApprovals.feature.routes,
    ...turns.feature.routes,
    ...memory.feature.routes,
    ...data.feature.routes,
  } satisfies Readonly<Record<TRouteName, (...args: never[]) => unknown>>;
  Object.assign(ports, {
    thread: thread.port,
    turns: turns.port,
    previews: turns.previews,
    own: own.port,
    agenda: agenda.port,
    memory: memory.port,
    actions: actions.port,
    connections: connections.port,
    companions: companionServices.port,
    mcpApprovals: mcpApprovals.port,
    delivery: delivery.port,
    profile: profile.port,
    agent: agent.port,
    usage: usage.port,
  } satisfies IPorts);
  core.attach(features);
  const route = createRouter(ROUTES, handlers, runtime.log);
  const isOpened = () => hasObjectTables(sql);
  const bringUp = () => bringObjectUp(sql, LISTS, features);
  if (isOpened()) bringUp();

  return {
    core,
    ports,
    features,
    open(opening) {
      bringUp();
      return core.change(() => profile.open(opening));
    },
    request(request) {
      if (!isOpened()) return Promise.resolve({ status: 503, body: refusalBody('unavailable') });
      return route(request);
    },
    wake() {
      if (isOpened()) core.wake();
    },
    sessionEnded(session) {
      if (isOpened()) {
        control.sessionEnded(session);
        turns.previews.clear();
        connections.sessionEnded(session);
        delivery.port.sessionEnded(session);
      }
    },
    async leave() {
      if (!isOpened()) return true;
      connections.leave();
      const [closed, removed] = await Promise.all([control.leave(), data.leave()]);
      return closed && removed;
    },
  };
}
