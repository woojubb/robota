/** The exact request of a run, within what the platform takes whatever the person has. */
import { MAX_BODY_BYTES } from '@robota-sdk/agent-platform/client';
import {
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  MAX_RUN_OUTPUT_TOKENS,
  MAX_TOOLS,
  estimateTokens,
  type IAgentRunMessage,
  type IAgentRunRequest,
  type IAgentTool,
} from '@robota-sdk/agent-platform-robota/contract';
import { addDays, cut, wellFormed, zonedParts } from '@robota-sdk/service-kit';

import { asksForBrowserVision } from '../../shared/browser-vision';
import { LOCALES, type IEntryView } from '../../shared/contract';
import { personalTools } from '../connections/personal';
import { words as app } from '../messages/thread';
import type { ICore } from '../person/core';
import type { ITool } from '../person/feature';
import type { IAgent, IComposed, IHistoryEntry, IOwnWork, IPorts } from '../person/ports';
import { dated, moment } from './clock';
import { ENTRIES_SHOWN, instructions, MEMORIES_CHARS } from './instructions';
import { withheldNames } from './names';
import { readingSource } from './reading';
import { createRefs } from './refs';
import { TOOL_NOTES } from './rules';

/** For what is sent around the request. */
const ENVELOPE_BYTES = 1_024;

/** Messages that waited together come as one input of at most 8,000 characters. */
const INPUT_CHARS = 8_000;
/** An answer is written at once; only what comes later than this was said by itself. */
const AT_ONCE_MS = 5 * 60_000;
const PAGES = 2;
const SEARCHES = 2;

/**
 * For each kind of run: how much is said before it, how far it may go, and for the guess of its size how
 * many calls it usually makes and how many tokens its tools bring back between two of them. A person's
 * day holds about a hundred messages, so what was said before is kept short; `recall` finds the rest.
 * What the person asks may end in a mail, which the model writes as part of a call: hence the long answer.
 */
const KINDS = {
  asked: {
    history: { entries: 40, chars: 10_000, eachChars: 1_500 },
    web: true,
    maxModelCalls: 10,
    maxOutputTokens: MAX_RUN_OUTPUT_TOKENS,
    usual: { calls: 2, brings: 500, writes: 200 },
  },
  look: {
    history: { entries: 12, chars: 4_000, eachChars: 800 },
    web: true,
    maxModelCalls: 10,
    maxOutputTokens: 2_500,
    usual: { calls: 4, brings: 4_000, writes: 300 },
  },
  briefing: {
    history: { entries: 12, chars: 4_000, eachChars: 800 },
    web: false,
    maxModelCalls: 4,
    maxOutputTokens: 800,
    usual: { calls: 1, brings: 0, writes: 300 },
  },
} as const;
type TKind = (typeof KINDS)[keyof typeof KINDS];

const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** The question the conversation opens with. Once something was said to it, a model only repeats it. */
const isAnswered = ({ text }: IHistoryEntry, after: readonly IHistoryEntry[]): boolean =>
  LOCALES.some((locale) => app[locale].first === text) && after.some(({ role }) => role === 'user');

/**
 * What was said before, each with its time where that does not follow from the message before it, and what
 * the app itself reported marked as that.
 */
function timed(entries: readonly IHistoryEntry[], zone: string): IAgentRunMessage[] {
  return entries
    .filter((one, at) => one.text.trim() !== '' && !isAnswered(one, entries.slice(at + 1)))
    .map(({ role, text, at, report }, index, all) => {
      const before = all[index - 1];
      const answers = before?.role === 'user' && at - before.at <= AT_ONCE_MS;
      const content = wellFormed(text);
      const mark = `${moment(at, zone)}${report ? ', report of the app' : ''}`;
      const isPlain = role === 'assistant' && answers && !report;
      return { role, content: isPlain ? content : `[${mark}] ${content}` };
    });
}

/** The newest messages that fit, in the order they were said. */
function newest(messages: readonly IAgentRunMessage[], room: number): IAgentRunMessage[] {
  let [chars, bytes, count] = [0, 0, 0];
  for (const message of [...messages].reverse()) {
    chars += message.content.length;
    bytes += bytesOf(message) + 1;
    if (count === MAX_HISTORY_MESSAGES || chars > MAX_HISTORY_CHARS || bytes > room) break;
    count += 1;
  }
  return messages.slice(messages.length - count);
}

/** A changing tool rejects invented fields at every object depth. */
function closed(node: Record<string, unknown>): Record<string, unknown> {
  const properties = node['properties'];
  const items = node['items'];
  const anyOf = node['anyOf'];
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  return {
    ...node,
    ...(node['type'] === 'object' ? { additionalProperties: false } : {}),
    ...(object(properties)
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).map(([name, part]) => [
              name,
              object(part) ? closed(part) : part,
            ]),
          ),
        }
      : {}),
    ...(object(items) ? { items: closed(items) } : {}),
    ...(Array.isArray(anyOf)
      ? { anyOf: anyOf.map((part) => (object(part) ? closed(part) : part)) }
      : {}),
  };
}

/** Tools as the platform takes them; the one that looks something up by a `query` stands first. */
function offered(tools: readonly ITool[], own: boolean): IAgentTool[] {
  const takesQuery = ({ parameters }: ITool) =>
    Array.isArray(parameters['required']) && parameters['required'].includes('query') ? 0 : 1;
  return tools
    .filter(({ doing }) => !own || doing === 'recalling')
    .toSorted((one, other) => takesQuery(one) - takesQuery(other))
    .map(({ name, description, parameters, doing }) => ({
      name,
      description: [description, TOOL_NOTES[name]].filter(Boolean).join(' '),
      parameters:
        doing === 'recalling' ? { ...parameters, additionalProperties: true } : closed(parameters),
    }));
}

/** The platform's own estimate, summed over the calls a run of this kind usually makes. */
function size(request: IAgentRunRequest, { usual }: TKind): number {
  const prompt = estimateTokens(JSON.stringify(request));
  const { calls, brings, writes } = usual;
  return calls * (prompt + writes) + ((calls * (calls - 1)) / 2) * brings;
}

function briefingInput(work: IOwnWork, ports: IPorts, zone: string): string {
  const { date } = zonedParts(work.tellAt, zone);
  const title = (entry: IEntryView) => JSON.stringify(entry.title);
  const today = ports.agenda
    .between(date, date)
    .filter(({ kind, at }) => kind !== 'briefing' && !(at && Date.parse(at) < work.tellAt));
  const tomorrow = ports.agenda
    .between(addDays(date, 1), addDays(date, 1))
    .filter(({ kind }) => kind !== 'briefing');
  const undated = ports.agenda.open(ENTRIES_SHOWN).filter(({ kind }) => kind === 'todo');
  const timeOf = (entry: IEntryView) =>
    entry.at ? zonedParts(Date.parse(entry.at), zone).time : (entry.time ?? 'any time');
  const lines = (entries: IEntryView[]) =>
    entries.slice(0, 20).map((entry) => `- ${timeOf(entry)}: ${title(entry)}`);
  const waiting = ports.actions.waiting();
  return [
    `The day: ${dated(date)}`,
    ...(today.length > 0 ? lines(today) : ['Nothing is on the agenda that day.']),
    ...(tomorrow.length > 0 ? ['The day after:', ...lines(tomorrow).slice(0, 3)] : []),
    ...(undated.length > 0
      ? ['To do, without a date:', ...undated.slice(0, 5).map((entry) => `- ${title(entry)}`)]
      : []),
    ...(waiting > 0 ? [`Waiting for their decision on a card: ${waiting}`] : []),
  ].join('\n');
}

export function createCompose(
  core: ICore,
  ports: IPorts,
  tools: () => readonly ITool[],
): IAgent['compose'] {
  return ({ words, at, own, searches: left, undone }): IComposed => {
    const kind = KINDS[own?.kind ?? 'asked'];
    const profile = ports.profile.get();
    const { zone } = profile;
    const input = !own ? words : own.kind === 'look' ? own.title : briefingInput(own, ports, zone);
    const refs = createRefs();
    const memories = ports.memory.forRun(input, MEMORIES_CHARS);
    const selected = new Set(
      [...words.matchAll(/(?:^|\s)@([a-z][a-z0-9-]{0,31})(?=$|[\s.,!?])/gu)].map(
        ([, name]) => name,
      ),
    );
    const mcpServers = own ? [] : ports.connections.forRun().filter(({ name }) => selected.has(name));
    const companionServices = own ? [] : ports.companions.forRun().filter(({ alias }) => selected.has(alias));
    const personal = own ? [] : ports.connections.personal().filter(({ name }) => selected.has(name));
    const external = !own && selected.size > 0;
    const said = ports.thread.history(kind.history);
    const reading = own || external ? 'local' : readingSource(input, said, core.now());
    const canSearch = reading === 'lookup' || reading === 'local';
    const searches = kind.web && canSearch ? Math.max(0, Math.min(left, SEARCHES)) : 0;
    const test = profile.browserHost === 'test';
    const browser = !own && !external && searches > 0 && (!test || profile.testBrowserAllowed);
    const browserVision = browser && asksForBrowserVision(input);
    const unavailable = [...selected].filter((name) =>
      !mcpServers.some((server) => server.name === name) &&
      !personal.some((service) => service.name === name) &&
      !companionServices.some((service) => service.alias === name),
    );
    const all = ports.memory.views();
    const withhold = () => {
      const last = new Map(all.map(({ name, at: spokenAt }) => [name, spokenAt]));
      const read = [input, ...[...memories, ...said].map(({ text }) => text)].join('\n');
      return withheldNames(profile, ports.memory.names(), (name) => last.get(name) ?? '', read);
    };
    const daily =
      kind.web && !external && (reading === 'local' || searches > 0)
        ? {
            builtins: {
              ...(reading === 'local' ? { dailyFortune: true } : {}),
              timeZone: zone,
              ...(searches > 0 ? { weather: true } : {}),
            },
          }
        : {};
    const request: IAgentRunRequest = {
      ...daily,
      instructions: instructions({
        profile,
        now: core.now(),
        ...(at !== undefined && core.now() - at > AT_ONCE_MS ? { writtenAt: at } : {}),
        refs,
        web: searches > 0,
        reading,
        browser,
        browserVision,
        ...daily,
        external,
        unavailable,
        ...(undone ? { undone } : {}),
        ...(own ? { own } : { words }),
        entries: own ? [] : ports.agenda.open(ENTRIES_SHOWN + 1),
        memories,
        memoriesInAll: all.length,
      }),
      input: cut(wellFormed(input), INPUT_CHARS),
      tools: [
        ...offered(
          external ? tools().filter(({ doing }) => doing === 'recalling') : tools(),
          own !== undefined,
        ),
        ...companionServices.flatMap(({ tools: local }) => local),
      ],
      ...(mcpServers.length > 0 ? { mcpServers } : {}),
      ...(searches > 0
        ? {
            web: {
              searches,
              pages: PAGES,
              withhold: withhold(),
              ...(browser ? { browser: true } : {}),
              ...(browser && test ? { browserHost: 'test' as const } : {}),
              ...(browserVision ? { browserVision: true, compareClick: true } : {}),
            },
          }
        : {}),
      maxModelCalls: kind.maxModelCalls,
      maxOutputTokens: kind.maxOutputTokens,
    };
    // A service is offered as one unit. Do not submit an oversized request or silently omit a grant.
    const personalServices: { name: string; url: string }[] = [];
    for (const service of personal) {
      const withService = [...(request.tools ?? []), ...personalTools(service)];
      if (withService.length > MAX_TOOLS ||
          bytesOf({ ...request, tools: withService }) > MAX_BODY_BYTES - ENVELOPE_BYTES) {
        request.instructions += `\nThe tools for @${service.name} do not fit. Ask the person to select fewer tools or name one service at a time.`;
        continue;
      }
      personalServices.push({ name: service.name, url: service.url });
      request.tools = withService;
    }
    const history = newest(timed(said, zone), MAX_BODY_BYTES - ENVELOPE_BYTES - bytesOf(request));
    const whole = { ...request, ...(history.length > 0 ? { history } : {}) };
    return {
      ...(personalServices.length ? { personalServices } : {}),
      request: whole, companionAliases: companionServices.map(({ alias }) => alias),
      refs: refs.keep(), units: size(whole, kind), searches,
    };
  };
}
