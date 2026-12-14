/**
 * Assembly of the hook-type executor registry for a session.
 *
 * Extracted from `create-session.ts` so the registry has one owner. The ordering rule below is the
 * reason it is worth a file of its own: it is a correctness property, not a formatting choice, and
 * it is stated here instead of being implied by the order of statements inside a much longer
 * function.
 */

import { GuardrailExecutor } from '@robota-sdk/agent-core';

import { AgentExecutor } from '../hooks/agent-executor.js';
import { PromptExecutor } from '../hooks/prompt-executor.js';
import { requireSessionModel } from './session-model.js';

import type { ICreateSessionOptionsBase } from './create-session-types.js';
import type { IHookTypeExecutor } from '@robota-sdk/agent-core';

/**
 * Build the executor registry, the host's built-ins first.
 *
 * The built-ins are the command and HTTP executors the host builds (`host.createHookExecutors`),
 * given the shell a product chose for command hooks. A host that lends none (a browser) seeds none,
 * and `assertConfiguredHookTypesExecutable` then refuses a config that declares a hook only they run.
 *
 * The session runs exactly the executors it is given — it has no built-ins of its own: an empty
 * array runs no hook handler and a non-empty array is the whole registry. So without this seeding,
 * supplying any one of `providerFactory` / `sessionFactory` / `guardrails` /
 * `additionalHookExecutors` would make the array non-empty and silently deregister `command` and
 * `http` — two executors the caller never named. Under a fail-open PreToolUse that was a silent
 * skip; once PreToolUse fails closed on an unregistered executor, the same config denies
 * EVERY tool call.
 *
 * Order is load-bearing: `runHooks` builds its lookup with `Map.set` in array order, so a later
 * entry of the same type wins. Built-ins are seeded FIRST precisely so a caller-supplied executor
 * can still override one. Seeding last would make the built-ins unoverridable, trading a fail-open
 * for a different loss of caller control.
 *
 * Seeding keeps the defaults from being dropped. The public InteractiveSession
 * option can explicitly omit the command and HTTP built-ins without affecting additive executors.
 */
export function buildHookTypeExecutors(options: ICreateSessionOptionsBase): IHookTypeExecutor[] {
  const executors: IHookTypeExecutor[] = options.disableBuiltInHookExecutors
    ? []
    : [
        ...(options.host.createHookExecutors?.({
          ...(options.commandHookShell !== undefined ? { shell: options.commandHookShell } : {}),
        }) ?? []),
      ];

  if (options.providerFactory) {
    executors.push(
      new PromptExecutor({
        providerFactory: options.providerFactory,
        defaultModel: requireSessionModel(options),
      }),
    );
  }
  if (options.sessionFactory) {
    executors.push(new AgentExecutor({ sessionFactory: options.sessionFactory }));
  }
  if (options.guardrails && Object.keys(options.guardrails).length > 0) {
    // Register the guardrail executor so a { type: 'guardrail' } hook definition runs
    // the consumer's guardrail set in parallel and fails the turn fast via the existing blocked path.
    executors.push(new GuardrailExecutor(options.guardrails));
  }
  if (options.additionalHookExecutors) {
    executors.push(...options.additionalHookExecutors);
  }

  return executors;
}
