/** What the parts of a person's object ask of each other, and what the object asks of the world. */
import type { PlatformClient } from '@robota-sdk/agent-platform/client';
import type {
  IAgentMcpServer,
  IAgentRunRequest,
  IAgentTool,
  IAgentToolCall,
  IAgentToolDecision,
  TAgentRun,
} from '@robota-sdk/agent-platform-robota/contract';

import type {
  IActionView,
  IChanges,
  IConnectionView,
  ICompanionServiceView,
  IDeviceInput,
  IEntryView,
  IItem,
  ITemporaryResult,
  ILetter,
  IMemoryView,
  IMcpApprovalView,
  INamedMemory,
  IProfile,
  ITurnView,
  TCard,
  TCause,
  TErrorCode,
  TLocale,
} from '../../shared/contract';
import type { IReadingBirth } from '../../shared/requested-site';
import type { IPost } from '../messages/post/mails';
import type { IRemoteBrowser } from '../remote-browser';
import type { ICallContext, IManyChange, IRefs, TToolDoing } from './feature';

export type TCardRef =
  | { kind: 'entry'; id: string; occurrence?: string }
  | { kind: 'action'; id: string }
  | { kind: 'mcp'; id: string }
  | Extract<TCard, { kind: 'push' | 'reading' }>;

/** `set`: the person set the time, it rings at any hour. `own`: it waits for the end of quiet hours. */
export type TUrgency = 'set' | 'own';

export interface INewItem {
  id?: string;
  who: 'person' | 'assistant';
  cause: TCause;
  text: string;
  at?: number;
  turn?: string;
  used?: string[];
  noted?: string[];
  sources?: { title: string; url: string }[];
  cards?: TCardRef[];
  cut?: true;
  notOnAgenda?: true;
  /** It sounds as if something was saved, changed or removed, and nothing was. */
  unchanged?: true;
  /** Tell the person also when they are not looking. `at` is the time it was set for. */
  deliver?: { urgency: TUrgency; at?: number };
}

export interface IWaitingWords {
  pos: number;
  text: string;
  at: number;
}

export interface IHistoryEntry {
  /** Only supplied when following the person's words across unbroken conversation positions. */
  pos?: number;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  /** The app's own words about what really happened, such as that a letter went out. */
  report?: true;
}

export interface IThread {
  /** Stores an item at the end and returns its position. The same `id` again changes nothing. */
  add(item: INewItem): number;
  amend(pos: number, change: { cards?: TCardRef[]; undelivered?: true; readingDate?: true }): void;
  item(pos: number): IItem | undefined;
  /** Locate a reviewed input from a live card on this person's thread. */
  readingBirthAt(pos: number, id: string): IReadingBirth | undefined;
  /** Removes the words for good; the pages drop the items. Returns how many there were. */
  remove(positions: readonly number[]): number;
  /**
   * The person still sees these turns, and what is added to them later; no run and no search reads them
   * again. `all`: everything that was said up to now.
   */
  hush(turns: readonly string[] | 'all'): void;
  ofTurns(turns: readonly string[]): IItem[];
  /** Shows items again whose card or memory changed. */
  refresh(kind: 'entry' | 'action' | 'mcp' | 'memory', id: string): void;
  /** Words of the person no turn has taken yet, the oldest first. */
  waiting(): IWaitingWords[];
  /** These words belong to the turn now. */
  take(positions: readonly number[], turn: string): void;
  /** What was said before, the oldest first, as much as fits; not the words a turn answers now. */
  history(bounds: {
    entries: number;
    chars: number;
    eachChars: number;
    /** For local reading cards only. Never pass these words to the agent. */
    readingBefore?: number;
  }): IHistoryEntry[];
  /** Items that contain one of the words, the newest first. */
  find(
    words: readonly string[],
    limit: number,
    forWhom?: 'person',
  ): (IHistoryEntry & { pos: number })[];
}

export interface ITurns {
  /** Looks whether words wait for an answer, and answers them. */
  kick(): void;
  /** Withdraw a queued or active run that carried a now-changed external connection. */
  connectionChanged(name: string): void;
  view(): ITurnView | undefined;
  /** Starts a run of the assistant's own, when none is open. */
  startOwn(work: IOwnWork): boolean;
  /** Ends for good: nothing new is sent; false while a run still needs cleanup. */
  close(): Promise<boolean>;
}

export interface IOwnWork {
  occurrence: string;
  kind: 'look' | 'briefing';
  title: string;
  /** When it is to be told; a run that takes much longer is given up. */
  tellAt: number;
}
export type TOwnOutcome =
  | {
      text: string;
      sources?: { title: string; url: string }[];
      /** The turn it was prepared in and the memories it rests on, so that deleting one reaches it. */
      turn: string;
      used?: string[];
    }
  | { failed: TErrorCode };

/** The assistant's own runs: what to prepare, and what comes of it. */
export interface IOwn {
  ended(work: IOwnWork, outcome: TOwnOutcome): void;
}

export interface IComposed {
  request: IAgentRunRequest;
  /** Paired local services chosen by an explicit alias in this request. */
  companionAliases: string[];
  /** Pin these destinations locally. Only tool definitions go into the Platform request. */
  personalServices?: { name: string; url: string }[];
  /** To be kept with the turn: `IAgent.refs` makes them usable again. */
  refs: string;
  /** Rough size, to reserve. */
  units: number;
  searches: number;
}

export interface IAgent {
  /** `at`: when the words were written, which may be hours before they are answered. */
  compose(input: {
    words: string;
    at?: number;
    own?: IOwnWork;
    searches: number;
    /** What it answered to these words before, saying that it did something, and had done nothing. */
    undone?: string;
  }): IComposed;
  refs(kept: string): IRefs & { keep(): string };
  /** Carries out the calls of one reply, in their order. */
  carryOut(
    calls: readonly { id: string; name: string; arguments: Record<string, unknown> }[],
    context: ICallContext,
  ): ICarriedOut[];
  /** What a tool is doing, for the page while it waits. */
  doing(tool: string): TToolDoing | undefined;
  /**
   * The answer as the page shows it, and the memories it names. `known`: the only addresses it may lead to,
   * given when the run has read from the web.
   */
  read(text: string, refs: IRefs, known?: readonly string[]): { text: string; used: string[] };
  /** Whether the words promise to speak up later. */
  promises(text: string): boolean;
  /**
   * Whether the words of a run that changed nothing say that something was kept, changed, removed or drafted
   * just now, or will be told. `refused`: a call of it that would have changed something was refused.
   */
  claims(text: string, run: { refused: boolean }): boolean;
}
export interface ICarriedOut {
  toolCallId: string;
  output: string;
  isError?: true;
  entries: string[];
  memories: string[];
  actions: string[];
}

export interface IPreparable extends IOwnWork {
  prepareAt: number;
}

export interface IAgenda {
  view(id: string): IEntryView | undefined;
  card(id: string, occurrence?: string): TCard | undefined;
  /** Open entries, the soonest first. */
  open(limit: number): IEntryView[];
  /** Open entries between two dates of the person, both included. */
  between(from: string, to: string): IEntryView[];
  next(): { title: string; at: string } | undefined;
  briefing(): IProfile['briefing'];
  setBriefing(change: Partial<IProfile['briefing']>): void;
  /** The person's zone changed. */
  zoneChanged(): void;
  /** Looks and briefings that are due to be prepared and have not been. */
  toPrepare(now: number): IPreparable[];
  prepareAt(): number | undefined;
  preparing(occurrence: string): void;
  prepared(occurrence: string, outcome: TOwnOutcome): void;
  /** Changes or removes what still is as it was at `updatedAt`; names what was left alone. */
  applyMany(
    many: IManyChange,
    updatedAt: Record<string, string>,
  ): { done: string[]; left: string[] };
}

export interface IMemory {
  /** What a run is told: all of it when it fits, else the nearest to the words. */
  forRun(words: string, chars: number): INamedMemory[];
  named(ids: readonly string[]): INamedMemory[];
  views(): IMemoryView[];
  /** Names of people that must not leave with a web search. */
  names(): string[];
  /** Remembers in which turns a memory was said or used, for its deletion. */
  link(memories: readonly string[], turn: string, how: 'noted' | 'used'): void;
  applyMany(many: IManyChange): { done: string[]; left: string[] };
}

export interface IActions {
  view(id: string): IActionView | undefined;
  /** Both give the id of what now waits for the person. */
  proposeLetter(letter: ILetter, call: ICallContext & { call: string }): string;
  proposeMany(many: IManyChange, call: ICallContext): string;
  waiting(): number;
  /** The messages they stood in were removed: their words go too, except of a letter being sent. */
  forget(ids: readonly string[]): void;
}

export interface IDelivery {
  announce(pos: number, urgency: TUrgency, at: number | undefined): void;
  /** A visible page of this session waits for changes until then. */
  looking(session: string, until: number): void;
  isLooking(): boolean;
  devices(): number;
  /** What a session subscribed ends with it. */
  sessionEnded(session: string): void;
}

export interface IProfiles {
  get(): IProfile;
  zone(): string;
  locale(): TLocale;
  /** The person was here. */
  visited(): void;
  lastVisit(): number;
  /** Since when there is an account. */
  openedAt(): number;
  /** The end of quiet hours when they hold now. */
  quietUntil(now: number): number | undefined;
}

export interface IConnections {
  /** Only services and exact tool names this person chose; every call still needs approval. */
  forRun(): IAgentMcpServer[];
  personal(): IConnectionView[];
  access(id: string): Promise<{
    token: string;
    safeResult(value: string | undefined): string | undefined;
  } | undefined>;
  rejected(id: string, token: string): void;
  byName(name: string): IConnectionView | undefined;
  /** In the turn's final transaction, records only approved successful results from pinned services. */
  recordResults(run: TAgentRun, submitted: string): void;
}

/** Public metadata and durable jobs for services declared by a user-owned paired process. */
export interface ICompanionServices {
  byAlias(alias: string): ICompanionServiceView | undefined;
  forRun(): { alias: string; tools: IAgentTool[] }[];
  snapshot(run: string, aliases: readonly string[]): void;
  current(run: string): boolean;
  handles(run: string, tool: string): boolean;
  ensure(run: string, action: string, expiresAt: string, call: IAgentToolCall): boolean;
  result(run: string, action: string, call: IAgentToolCall): ICarriedOut & {
    changed: false; refused: boolean; external: boolean;
  };
  approvalView(id: string): IMcpApprovalView | undefined;
  decide(id: string, approve: boolean): IMcpApprovalView;
  cancelRun(run: string): void;
  finishRun(run: string): void;
  revoke(alias: string): void;
  revokeDevice(id: string): string[];
  forget(ids: readonly string[]): void;
  successfulSources(run: string): string[];
}

export interface IMcpApprovals {
  snapshot(run: string, servers: readonly { name: string; url: string }[]): void;
  current(run: string, servers: readonly IAgentMcpServer[]): boolean;
  view(id: string): IMcpApprovalView | undefined;
  ensure(run: string, action: string, expiresAt: string, call: IAgentToolCall): boolean;
  personalResult(run: string, action: string, call: IAgentToolCall): ICarriedOut & {
    changed: false; refused: boolean; external: boolean;
  };
  decision(run: string, action: string, call: IAgentToolCall): IAgentToolDecision;
  cancelRun(run: string): void;
  finishRun(run: string): void;
  revoke(server: string): void;
  forget(ids: readonly string[]): void;
}

export interface IPorts {
  usage: {
    trigger(): void;
    mail(
      action: 'reminder' | 'letter',
      outcome: 'accepted' | 'cancelled' | 'failed' | 'unknown',
    ): void;
  };
  previews: {
    view(): Pick<IChanges, 'browser'>;
    prune(): void;
  };
  thread: IThread;
  turns: ITurns;
  own: IOwn;
  agent: IAgent;
  agenda: IAgenda;
  memory: IMemory;
  actions: IActions;
  delivery: IDelivery;
  profile: IProfiles;
  connections: IConnections;
  companions: ICompanionServices;
  mcpApprovals: IMcpApprovals;
}

/** The counts over everybody, kept by the directory. What carries an id may be repeated. */
export interface IService {
  reserve(input: {
    run: string;
    lane: 'asked' | 'own';
    units: number;
    searches: number;
  }): Promise<{ searches: number } | 'day_used'>;
  settle(input: { run: string; units?: number; searches?: number }): Promise<void>;
  /** Each call takes one from the daily allowance shared by all users. */
  take(what: 'letters' | 'mails' | 'temporarySearches' | 'remoteBrowsers'): Promise<boolean>;
  /** Addresses that want no letters. */
  stopped(address: string): Promise<boolean>;
  /** The next time this object has to act, so that somebody notices when it does not. */
  expect(at: number | null): Promise<void>;
}

export interface IPushMessage {
  title: string;
  body: string;
  pos: number;
}
export type TPushAnswer = 'taken' | 'gone' | 'later' | 'refused';

/** What a mail service said: `refused` is final, `later` may be tried again, `unknown` may have gone out. */
export type TMailAnswer = 'taken' | 'refused' | 'later' | 'unknown';

export interface IHost {
  /** Who this object belongs to; empty before anybody signed in. */
  person(): string;
  /** The random id the platform knows this person by (`endUserId` of every run); it says nothing here. */
  endUser(): string;
  /** Use the directory address saved at account creation, never an address from a request. */
  testBrowserAllowed?(profileEmail: string): boolean;
  platform: Pick<
    PlatformClient,
    | 'remoteBrowserNetwork'
    | 'putRun'
    | 'getRun'
    | 'answerRun'
    | 'cancelRun'
    | 'deleteRun'
    | 'retireRun'
    | 'deleteEndUserRuns'
  >;
  resources?: {
    newId(): string;
    record: PlatformClient['recordResource'];
  };
  service: IService;
  push(device: IDeviceInput, message: IPushMessage): Promise<TPushAnswer>;
  remoteBrowser?: IRemoteBrowser;
  /** Check the directory again after a private session waits on the network. */
  sessionCurrent?(session: string): Promise<boolean>;
  temporarySearch?(query: string): Promise<ITemporaryResult[]>;
  pushKey: string;
  mail(kind: 'reminder' | 'letter', mail: IPost): Promise<TMailAnswer>;
  /** Links that stop reminder mails, or letters to an address, without signing in. */
  stopLink(kind: 'reminders' | 'letters', address: string): Promise<string>;
  publicUrl: string;
  log(event: string, detail: Record<string, unknown>): void;
}
