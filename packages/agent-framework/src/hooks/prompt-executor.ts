/**
 * Prompt hook executor — evaluates a prompt via an AI model.
 *
 * Makes a single-turn LLM call with hook input context as the prompt.
 * Parses { ok: boolean, reason?: string } from the AI response.
 *
 * Outcomes: `ok: true` → `allow`; `ok: false` → `deny` with its reason; a non-boolean
 * or missing `ok`, or an unparseable response → `error`/`malformed-response`; a provider or
 * session failure → `error`/`transport-failure`. The three stay distinct instead of collapsing
 * into one exit code 1.
 */

import { runModelHook } from './model-hook.js';

import type {
  IPromptHookDefinition,
  IHookInput,
  THookOutcome,
  IHookTypeExecutor,
  THookDefinition,
} from '@robota-sdk/agent-core';

/** A minimal provider interface for single-turn completion. */
export interface IPromptProvider {
  complete(prompt: string): Promise<string>;
}

/** Factory that creates a provider instance, optionally for a specific model. */
export type TProviderFactory = (model?: string) => IPromptProvider;

/** Constructor options for PromptExecutor. */
export interface IPromptExecutorOptions {
  providerFactory: TProviderFactory;
  defaultModel?: string;
}

export class PromptExecutor implements IHookTypeExecutor {
  readonly type = 'prompt' as const;

  private readonly providerFactory: TProviderFactory;
  private readonly defaultModel: string | undefined;

  constructor(options: IPromptExecutorOptions) {
    this.providerFactory = options.providerFactory;
    this.defaultModel = options.defaultModel;
  }

  execute(definition: THookDefinition, input: IHookInput): Promise<THookOutcome> {
    const promptDef = definition as IPromptHookDefinition;
    const model = promptDef.model ?? this.defaultModel;

    return runModelHook('prompt', input, `${promptDef.prompt}\n\nContext:`, (prompt) =>
      this.providerFactory(model).complete(prompt),
    );
  }
}
