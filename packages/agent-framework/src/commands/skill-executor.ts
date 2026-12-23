/**
 * Skill execution logic.
 * Handles both fork-based (subagent) and inject-based (user message) execution.
 */

import { ForkExecutionUnavailableError } from './fork-execution-unavailable-error.js';
import {
  preprocessShellCommands,
  substituteVariables,
  type ISkillPromptContext,
  type TShellExecFn,
} from '../utils/skill-prompt.js';

import type { ICommand } from '../command-api/types.js';
import type { TModelEffort } from '@robota-sdk/agent-core';
import type { ISkillContentActivation } from '@robota-sdk/agent-interface/command';

/** Options passed to the fork execution callback */
export interface IForkExecutionOptions {
  /** Cancellation belongs to the execution that owns these instructions. */
  signal?: AbortSignal;
  /** Agent identity to use (e.g., 'Explore', 'Plan') */
  agent?: string;
  /** Tools the subagent is allowed to use */
  allowedTools?: string[];
  /** Reasoning effort override for the forked session. */
  effort?: TModelEffort;
  /** Model override for this fork only; the parent provider/session is unchanged. */
  model?: string;
}

/** Callback interface for skill execution infrastructure */
export interface ISkillExecutionCallbacks {
  signal?: AbortSignal;
  /** Injection transfers a verified window to the actual model turn; it closes when that turn ends. */
  retainActivation?: (activation: ISkillContentActivation) => void;
  /**
   * Run skill content in an isolated subagent session.
   * The content becomes the subagent's prompt.
   * Returns the subagent's response.
   */
  runInFork?: (
    content: string,
    options: IForkExecutionOptions,
    activation?: ISkillContentActivation,
  ) => Promise<string>;
  /** Describe how this execution can read the activation's supporting resources. */
  describeResources?: (activation: ISkillContentActivation) => string;
  /** Shell exec function for preprocessing `` !`cmd` `` patterns — injected from composition root. */
  shellExec?: TShellExecFn;
}

/** Result of skill execution */
export interface ISkillExecutionResult {
  /** Execution mode used */
  mode: 'fork' | 'inject';
  /** For inject mode: the prompt to send as a user message */
  prompt?: string;
  /** For fork mode: the subagent's response */
  result?: string;
}

/**
 * Build the processed skill content with variable substitution.
 * Returns the raw content after substitution (no XML wrapping).
 */
async function buildProcessedContent(
  skill: ICommand,
  args: string,
  callbacks: ISkillExecutionCallbacks,
  context?: ISkillPromptContext,
  allowShellPreprocessing = true,
): Promise<string | null> {
  if (!skill.skillContent) return null;
  // Commands run before substitution, so the model's `$ARGUMENTS` never reach a shell; the skill's
  // own variables reach it as environment variables instead.
  // Set even when empty, so a value the host process happens to carry never stands in for them.
  const env: Record<string, string> = {
    CLAUDE_SKILL_DIR: context?.skillDir ?? '',
    CLAUDE_SESSION_ID: context?.sessionId ?? '',
    CLAUDE_PLUGIN_ROOT: context?.pluginRoot ?? '',
  };
  const preprocessed = allowShellPreprocessing
    ? await preprocessShellCommands(skill.skillContent, callbacks.shellExec, env)
    : skill.skillContent;
  return substituteVariables(preprocessed, args, context);
}

/**
 * Build an inject-mode prompt from a skill command.
 * Wraps content in skill XML tags for the model.
 */
async function buildInjectPrompt(
  skill: ICommand,
  args: string,
  callbacks: ISkillExecutionCallbacks,
  context?: ISkillPromptContext,
  allowShellPreprocessing = true,
): Promise<string> {
  const processed = await buildProcessedContent(
    skill,
    args,
    callbacks,
    context,
    allowShellPreprocessing,
  );
  if (processed) {
    const userInstruction = args || skill.description;
    return `<skill name="${skill.name}">\n${processed}\n</skill>\n\nExecute the "${skill.name}" skill: ${userInstruction}`;
  }
  return `Use the "${skill.name}" skill: ${args || skill.description}`;
}

/**
 * Execute a skill command.
 *
 * When `context: 'fork'`, the skill runs in an isolated subagent session
 * via the `runInFork` callback. Throws if `runInFork` is not available.
 * For non-fork skills, the content is returned as a prompt for injection
 * into the current session.
 */
export async function executeSkill(
  skill: ICommand,
  args: string,
  callbacks: ISkillExecutionCallbacks,
  context?: ISkillPromptContext,
): Promise<ISkillExecutionResult> {
  if (skill.model !== undefined && skill.context !== 'fork') {
    throw new Error('Skill model requires context: fork');
  }
  callbacks.signal?.throwIfAborted();
  const activation = await skill.skillContentLoader?.acquire(callbacks.signal);
  let transferred = false;
  try {
    await activation?.validate();
    callbacks.signal?.throwIfAborted();
    const resourceInstructions = activation ? callbacks.describeResources?.(activation) : undefined;
    const resourceSuffix = resourceInstructions ? `\n\n${resourceInstructions}` : '';
    const result = await executeLoadedSkill(
      activation ? { ...skill, skillContent: activation.content } : skill,
      args,
      activation && callbacks.runInFork
        ? {
            ...callbacks,
            runInFork: async (content, options) => {
              await activation.validate();
              callbacks.signal?.throwIfAborted();
              return callbacks.runInFork!(
                content + resourceSuffix,
                {
                  ...options,
                  ...(callbacks.signal ? { signal: callbacks.signal } : {}),
                },
                activation,
              );
            },
          }
        : callbacks,
      context,
      activation === undefined,
    );
    await activation?.validate();
    callbacks.signal?.throwIfAborted();
    if (result.prompt !== undefined) result.prompt += resourceSuffix;
    if (activation && result.mode === 'inject') {
      if (!callbacks.retainActivation)
        throw new Error('Lazy skill injection requires an owning turn.');
      callbacks.retainActivation(activation);
      transferred = true;
    }
    return result;
  } finally {
    if (!transferred) activation?.close();
  }
}

async function executeLoadedSkill(
  skill: ICommand,
  args: string,
  callbacks: ISkillExecutionCallbacks,
  context: ISkillPromptContext | undefined,
  allowShellPreprocessing: boolean,
): Promise<ISkillExecutionResult> {
  // Fork execution: isolated subagent session
  if (skill.context === 'fork') {
    if (!callbacks.runInFork) {
      throw new ForkExecutionUnavailableError();
    }

    const content = await buildProcessedContent(
      skill,
      args,
      callbacks,
      context,
      allowShellPreprocessing,
    );
    const prompt = content ?? `Use the "${skill.name}" skill: ${args || skill.description}`;

    const options: IForkExecutionOptions = {};
    if (callbacks.signal) options.signal = callbacks.signal;
    if (skill.agent) options.agent = skill.agent;
    if (skill.allowedTools) options.allowedTools = skill.allowedTools;
    if (skill.effort) options.effort = skill.effort;
    if (skill.model) options.model = skill.model;

    const result = await callbacks.runInFork(prompt, options);
    return { mode: 'fork', result };
  }

  // Inject execution: return prompt for current session
  const prompt = await buildInjectPrompt(skill, args, callbacks, context, allowShellPreprocessing);
  return { mode: 'inject', prompt };
}
