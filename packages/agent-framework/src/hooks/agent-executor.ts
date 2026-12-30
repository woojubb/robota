/**
 * Agent hook executor — delegates to a subagent session.
 *
 * Creates a subagent session with maxTurns and timeout limits,
 * runs hook input as the initial prompt, and parses the result.
 *
 * Outcomes: `ok: true` → `allow`; `ok: false` → `deny` with its reason; a non-boolean or
 * missing `ok`, or an unparseable response → `error`/`malformed-response`; a session failure →
 * `error`/`transport-failure`. The last two stay distinct instead of collapsing into one exit
 * code 1.
 */

import { runModelHook } from './model-hook.js';

import type {
  IAgentHookDefinition,
  IHookInput,
  THookOutcome,
  IHookTypeExecutor,
  THookDefinition,
} from '@robota-sdk/agent-core';

/** Default maximum turns for the subagent session. */
const DEFAULT_MAX_TURNS = 50;

/** Default timeout in seconds. */
const DEFAULT_TIMEOUT_SECONDS = 60;

/** A minimal session interface for running a prompt. */
export interface IAgentSession {
  run(prompt: string): Promise<string>;
}

/** Factory that creates a session instance with the given options. */
export type TSessionFactory = (options: { maxTurns?: number; timeout?: number }) => IAgentSession;

/** Constructor options for AgentExecutor. */
export interface IAgentExecutorOptions {
  sessionFactory: TSessionFactory;
}

export class AgentExecutor implements IHookTypeExecutor {
  readonly type = 'agent' as const;

  private readonly sessionFactory: TSessionFactory;

  constructor(options: IAgentExecutorOptions) {
    this.sessionFactory = options.sessionFactory;
  }

  execute(definition: THookDefinition, input: IHookInput): Promise<THookOutcome> {
    const agentDef = definition as IAgentHookDefinition;
    const maxTurns = agentDef.maxTurns ?? DEFAULT_MAX_TURNS;
    const timeout = agentDef.timeout ?? DEFAULT_TIMEOUT_SECONDS;

    return runModelHook('agent', input, 'Hook input:', (prompt) =>
      this.sessionFactory({ maxTurns, timeout }).run(prompt),
    );
  }
}
