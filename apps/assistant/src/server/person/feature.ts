/** What a part of a person's object brings along. `compose.ts` puts the parts together. */
import type { IRoutes, TErrorCode, TRouteName } from '../../shared/contract';

/** A refusal the page is told about, by its code. */
export class Refusal extends Error {
  constructor(readonly code: TErrorCode) {
    super(code);
    this.name = 'Refusal';
  }
}

export function refuse(code: TErrorCode): never {
  throw new Refusal(code);
}

export interface IRouteInput<K extends TRouteName> {
  params: readonly string[];
  query: Readonly<Partial<IRoutes[K]['query']>>;
  /** As it came: a route checks what it uses. */
  body: Record<string, unknown>;
  /** The digest of the session that asks. */
  session: string;
}
export type TRoutes = {
  readonly [K in TRouteName]?: (
    input: IRouteInput<K>,
  ) => IRoutes[K]['answer'] | Promise<IRoutes[K]['answer']>;
};

/** What the model is doing with a tool, for the page while it waits. */
export type TToolDoing = 'recalling' | 'noting' | 'planning';

/** The state a run has while its tools are carried out. */
export interface ICallContext {
  run: string;
  turn: string;
  startedAt: number;
  /** The run has read something from the web: what it wants to change may not be the person's wish. */
  web: boolean;
  refs: IRefs;
}

/** Short names such as `m3` and `e7` for what a run is told about; models copy long ids wrongly. */
export interface IRefs {
  /** The id behind a short name of that kind. */
  id(kind: 'm' | 'e', ref: unknown): string | undefined;
  /** The short name of an id; made when it has none yet. */
  ref(kind: 'm' | 'e', id: string): string;
}

export interface IToolOutcome {
  /** What the model reads. */
  output: string;
  isError?: true;
  /** What was made or changed, shown under the answer and kept from a second try. */
  entries?: string[];
  memories?: string[];
  actions?: string[];
}

/** Several entries or memories a call would change or remove. */
export interface IManyChange {
  what: 'entries' | 'memories';
  does: 'remove' | 'change';
  ids: string[];
  change?: Record<string, unknown>;
}

export interface ITool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  doing: TToolDoing;
  /** Not carried out in a run that has read from the web. */
  ownWishOnly?: true;
  /** Names what a call would change, so that the targets of all calls of one reply are counted together. */
  many?(args: Record<string, unknown>, call: ICallContext): IManyChange | undefined;
  /** Carried out once for each call, in one step with the note that it was. */
  run(args: Record<string, unknown>, call: ICallContext & { call: string }): IToolOutcome;
}

export interface IFeature {
  readonly name: string;
  /** One list of statements for each step of the schema. A step is never changed, only followed by another. */
  readonly tables?: readonly (readonly string[])[];
  readonly routes?: TRoutes;
  readonly tools?: readonly ITool[];
  /** The earliest moment this part has something to do. */
  wakeAt?(): number | undefined;
  /** Does what is due. It only writes; what talks to the outside is started through `core.beside`. */
  onWake?(now: number): void;
  /** Everything of the person this part keeps, for the download. */
  export?(): Record<string, unknown>;
}
