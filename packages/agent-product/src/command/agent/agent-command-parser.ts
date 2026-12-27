import { DEFAULT_AGENT_TYPE } from '@robota-sdk/agent-framework';

import type { TBackgroundTaskIsolation } from '@robota-sdk/agent-interface/execution';

export type TAgentMode = 'background';

export interface IAgentRunRequest {
  readonly agentType: string;
  readonly label: string;
  readonly mode: TAgentMode;
  readonly prompt: string;
  readonly model?: string;
  readonly isolation?: TBackgroundTaskIsolation;
}

interface IParsedAgentOptions {
  readonly agentType?: string;
  readonly model?: string;
  readonly isolation?: TBackgroundTaskIsolation;
  readonly positional: string[];
}

export function tokenizeArgs(args: string): { tokens: string[]; unclosed: boolean } {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let escaped = false;
  let quoted = false;

  for (const char of args) {
    if (escaped) {
      if (char !== quote && char !== '\\') current += '\\';
      current += char;
      escaped = false;
      continue;
    }
    if (quote && char === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      quoted = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (quoted || current.length > 0) {
        tokens.push(current);
        current = '';
        quoted = false;
      }
      continue;
    }
    current += char;
  }

  if (quoted || current.length > 0) tokens.push(current);
  return { tokens, unclosed: quote !== undefined };
}

function parseOptions(
  tokens: readonly string[],
  parallel?: { hasModel: (value: string) => boolean; agents: ReadonlySet<string> },
): IParsedAgentOptions {
  const positional: string[] = [];
  let agentType: string | undefined;
  let model: string | undefined;
  let isolation: TBackgroundTaskIsolation | undefined;

  const valueAfter = (index: number): string => {
    const value = tokens[index + 1];
    if (!value?.trim() || value.startsWith('-')) {
      throw new Error('Missing value for ' + tokens[index]);
    }
    return value;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (parallel && (token === '--wait' || token === '--detach')) continue;
    if (token === '--background') {
      continue;
    }
    if (token === '--agent' || token === '--type' || token === '-a') {
      agentType = valueAfter(index);
      if (parallel && !parallel.agents.has(agentType)) {
        throw new Error('Choose an available agent from /agent list.');
      }
      index += 1;
      continue;
    }
    if (token === '--model') {
      model = valueAfter(index);
      // An assignment can look like a model ID. Only the host's catalog can
      // disambiguate it without silently losing a job.
      if (parallel && /[:=]/u.test(model) && !parallel.hasModel(model)) {
        throw new Error('Expected a model ID before the first assignment. Check /model.');
      }
      index += 1;
      continue;
    }
    if (token === '--isolation') {
      const value = valueAfter(index);
      if (value !== 'none' && value !== 'worktree') {
        throw new Error('Use --isolation worktree or --isolation none.');
      }
      if (isolation !== undefined) throw new Error('Specify --isolation once.');
      isolation = value;
      index += 1;
      continue;
    }
    if (token !== undefined) positional.push(token);
  }

  return {
    positional,
    ...(agentType ? { agentType } : {}),
    ...(model ? { model } : {}),
    ...(isolation ? { isolation } : {}),
  };
}

function createRequest(
  options: Pick<IParsedAgentOptions, 'model' | 'isolation'>,
  agentType: string,
  label: string,
  prompt: string,
): IAgentRunRequest {
  return {
    agentType,
    label,
    mode: 'background',
    prompt,
    ...(options.model ? { model: options.model } : {}),
    ...(options.isolation ? { isolation: options.isolation } : {}),
  };
}

export function parseRunRequest(
  tokens: readonly string[],
  availableAgentNames: ReadonlySet<string>,
): IAgentRunRequest | undefined {
  const options = parseOptions(tokens);
  const [first, ...rest] = options.positional;
  let agentType = options.agentType ?? DEFAULT_AGENT_TYPE;
  let promptParts = options.positional;

  if (!options.agentType && first && availableAgentNames.has(first)) {
    agentType = first;
    promptParts = rest;
  }

  const prompt = promptParts.join(' ').trim();
  if (!prompt) return undefined;
  return createRequest(options, agentType, agentType, prompt);
}

export function parseParallelRequests(
  tokens: readonly string[],
  availableAgentNames: ReadonlySet<string>,
  hasModel: (value: string) => boolean,
): IAgentRunRequest[] {
  const options = parseOptions(tokens, { agents: availableAgentNames, hasModel });
  const requests: IAgentRunRequest[] = [];
  for (const token of options.positional) {
    // Only the first separator belongs to the label. Everything after the prompt's
    // colon, including assignments, query strings and additional colons, is literal.
    const separator = token.search(/[:=]/u);
    if (separator < 1 || token.startsWith('-')) return [];
    const label = token.slice(0, separator);
    let prompt = token.slice(separator + 1);
    let agentType =
      options.agentType ?? (availableAgentNames.has(label) ? label : DEFAULT_AGENT_TYPE);
    const colon = prompt.indexOf(':');
    if (token[separator] === '=' && colon !== -1) {
      agentType = prompt.slice(0, colon);
      prompt = prompt.slice(colon + 1);
    }
    if (!label.trim() || !agentType.trim() || !prompt.trim()) return [];
    requests.push(createRequest(options, agentType, label, prompt));
  }
  return requests;
}

/** Preserve quotes, whitespace and flag-like words inside the shared prompt. */
export function parseComparison(args: string): { jobs: IAgentRunRequest[]; wait: boolean } {
  const boundary = /\s--\s/u.exec(args);
  const prompt = boundary ? args.slice(boundary.index + boundary[0].length).trim() : '';
  const {
    tokens: [, mode, ...names],
    unclosed,
  } = tokenizeArgs(args.slice(0, boundary?.index));
  const wait = names[0] !== '--detach';
  if (!wait || names[0] === '--wait') names.shift();
  if (
    unclosed ||
    mode !== '--compare' ||
    !prompt ||
    names.length < 2 ||
    names.some((name) => name.startsWith('-'))
  ) {
    return { jobs: [], wait };
  }
  const jobs = names.map((agentType, index) =>
    createRequest(
      { isolation: 'worktree' },
      agentType,
      agentType + '-' + String(index + 1),
      prompt,
    ),
  );
  return { jobs, wait };
}
