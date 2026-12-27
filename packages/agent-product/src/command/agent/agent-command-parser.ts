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

export function tokenizeArgs(args: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let escaped = false;

  for (const char of args) {
    if (escaped) {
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
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }

  if (current.length > 0) tokens.push(current);
  return tokens;
}

function parseOptions(tokens: readonly string[]): IParsedAgentOptions {
  const positional: string[] = [];
  let agentType: string | undefined;
  let model: string | undefined;
  let isolation: TBackgroundTaskIsolation | undefined;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--background') {
      continue;
    }
    if (token === '--agent' || token === '--type' || token === '-a') {
      agentType = tokens[index + 1];
      index += 1;
      continue;
    }
    if (token === '--model') {
      model = tokens[index + 1];
      index += 1;
      continue;
    }
    if (token === '--isolation') {
      const value = tokens[index + 1];
      if (value === 'none' || value === 'worktree') isolation = value;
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
): IAgentRunRequest[] {
  const options = parseOptions(tokens);
  return options.positional
    .map((token) => parseAgentJobToken(token, options, availableAgentNames))
    .filter((job): job is IAgentRunRequest => job !== undefined);
}

function parseAgentJobToken(
  token: string,
  options: IParsedAgentOptions,
  availableAgentNames: ReadonlySet<string>,
): IAgentRunRequest | undefined {
  const equalsIndex = token.indexOf('=');
  if (equalsIndex > 0) {
    const label = token.slice(0, equalsIndex);
    const spec = token.slice(equalsIndex + 1);
    return parseAgentPromptSpec(label, spec, options, availableAgentNames);
  }

  const colonIndex = token.indexOf(':');
  if (colonIndex <= 0 || colonIndex === token.length - 1) return undefined;
  const head = token.slice(0, colonIndex);
  const prompt = token.slice(colonIndex + 1);
  const agentType =
    options.agentType ?? (availableAgentNames.has(head) ? head : DEFAULT_AGENT_TYPE);
  return createRequest(options, agentType, head, prompt);
}

function parseAgentPromptSpec(
  label: string,
  spec: string,
  options: IParsedAgentOptions,
  availableAgentNames: ReadonlySet<string>,
): IAgentRunRequest | undefined {
  const colonIndex = spec.indexOf(':');
  if (colonIndex === -1) {
    const agentType =
      options.agentType ?? (availableAgentNames.has(label) ? label : DEFAULT_AGENT_TYPE);
    return createRequest(options, agentType, label, spec);
  }
  if (colonIndex === 0 || colonIndex === spec.length - 1) return undefined;
  return createRequest(options, spec.slice(0, colonIndex), label, spec.slice(colonIndex + 1));
}

/** Preserve quotes, whitespace and flag-like words inside the shared prompt. */
export function parseComparison(args: string): { jobs: IAgentRunRequest[]; wait: boolean } {
  const boundary = /\s--\s/u.exec(args);
  const prompt = boundary ? args.slice(boundary.index + boundary[0].length).trim() : '';
  const [, mode, ...names] = tokenizeArgs(args.slice(0, boundary?.index));
  const wait = names[0] !== '--detach';
  if (!wait || names[0] === '--wait') names.shift();
  if (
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
