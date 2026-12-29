import type {
  IAIProvider,
  TProviderCallObservation,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import { assembleProduct } from '@robota-sdk/agent-product';

import {
  ExecutionError,
  addUsage,
  type ICapabilityExecutor,
  type IExecutionContext,
  type IUsage,
} from '@robota-sdk/agent-platform';

import { AGENT_TURN, type IAgentTurnResult, type IAgentTurnRunRequest } from './agent-turn.js';
import { nothingWithinBound, observeCalls, reachedLengthBound } from './length-bound.js';
import { modelFailure } from './model-failure.js';
import { modelCeiling, type IModelSupplyPolicy, type TModelCeiling } from './model-supply.js';
import { callsUsage } from './model-usage.js';
import { checkAllowance, estimateTokens } from './unit-limit.js';
import { DEFAULT_OUTPUT_TOKENS, estimatedUse, failedCallUnits } from './unstated-use.js';

export interface IRobotaAgentTurnConfig {
  /**
   * Builds the provider that answers a run; it receives the run's model. The host chooses the provider
   * and holds its credential, and leaves this out when it has none, which makes the capability
   * unavailable.
   */
  createProvider?: (model: string) => IAIProvider;
  /** Opt into per-operation evidence and preflight ceilings without changing token limits. */
  supply?: IModelSupplyPolicy;
}

const DEFAULT_INSTRUCTIONS = 'You are a helpful assistant. Answer directly and briefly.';
const MAX_TURNS = 4;

/** One agent turn on a Robota session with no local tools: the credential stays here, the caller supplies text. */
export class RobotaAgentTurn implements ICapabilityExecutor<
  IAgentTurnRunRequest,
  IAgentTurnResult
> {
  readonly capability = AGENT_TURN;

  constructor(private readonly config: IRobotaAgentTurnConfig) {}

  isAvailable(): boolean {
    return this.config.createProvider !== undefined;
  }

  async execute(
    request: IAgentTurnRunRequest,
    signal: AbortSignal,
    context: Partial<Pick<IExecutionContext, 'allowance' | 'spending'>> = {},
  ): Promise<{ result: IAgentTurnResult; usage: IUsage }> {
    const created = this.config.createProvider?.(request.model);
    if (!created) throw new ExecutionError('unavailable', 'No provider credential is configured');
    const prompt = estimateTokens(`${request.instructions ?? ''}${request.input}`);
    const maxOutput = request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
    checkAllowance('agent.turn', context.allowance, prompt);
    const { supply } = this.config;
    const ceilings: TModelCeiling[] = [];
    if (!supply) await context.spending?.(estimatedUse(prompt));
    let lastReply: TUniversalMessage | undefined;
    /** What each call counts as unless it states its use; one still under way counts as stopped. */
    const estimates: number[] = [];
    // The run's spend is what its calls settled with, so a run that is cancelled or fails after a
    // call settled still reports the tokens and the charge that call stated.
    const calls: TProviderCallObservation[] = [];
    const spent = (): IUsage => {
      const stated = callsUsage(calls, supply && { ...supply, ceilings });
      // The session makes its calls one after another, so an observation is of the call at its place.
      const uses = calls.flatMap((call) => ('usage' in call ? [call.usage.provenance] : []));
      const units = estimates
        .filter((_units, at) => uses[at] !== 'complete')
        .reduce((sum, estimate) => sum + estimate, 0);
      return units > 0 ? addUsage(stated, estimatedUse(units)) : stated;
    };
    const provider = observeCalls(created, async (messages, options) => {
      const at = estimates.length;
      if (supply) {
        // Session calls are sequential but the final observation may arrive later. Never
        // authorize the next request against a budget missing its predecessor.
        const ordered = at === calls.length;
        const ceiling: TModelCeiling = ordered
          ? modelCeiling(
              supply,
              options?.model ?? request.model,
              options?.maxTokens ?? maxOutput,
              { messages, tools: options?.tools },
              messages.some(
                (message) =>
                  'parts' in message &&
                  !!message.parts?.some((part) => part.type === 'image_inline'),
              ),
            )
          : { nextUnbounded: 1 };
        const estimate = estimatedUse(prompt);
        await context.spending?.(
          addUsage(spent(), { ...estimate, detail: { ...estimate.detail, ...ceiling } }),
        );
        signal.throwIfAborted();
        // An unmetered host may proceed. Without settlement order neither receipt can be
        // matched to its original ceiling, so hold both.
        if (!ordered) ceilings.fill({ nextUnbounded: 1 });
        ceilings.push(ceiling);
      }
      const ended = (error: unknown, stopped: boolean) =>
        failedCallUnits(error, { prompt, maxOutput, stopped });
      estimates.push(ended(undefined, true));
      return {
        replied: (reply) => {
          lastReply = reply;
          estimates[at] = prompt + estimateTokens(JSON.stringify(reply.content));
        },
        failed: (error) => (estimates[at] = ended(error, signal.aborted)),
      };
    });
    const product = assembleProduct({
      id: 'hosted-run',
      providerDefinitions: [],
      provider,
      packs: [],
    });
    const session = product.buildRuntime({
      session: {
        host: {},
        onProviderCall: (call) => calls.push(call),
        cwd: '/run',
        provider,
        model: request.model,
        bare: true,
        defaultTools: [],
        maxTurns: MAX_TURNS,
        maxOutputTokens: maxOutput,
        systemPrompt: request.instructions ?? DEFAULT_INSTRUCTIONS,
        deniedTools: ['report_goal_status', 'report_loop_decision', 'peer_send_file'],
        allowedTools: [],
      },
    });
    session.on('permission_request', ({ id }) => session.resolvePermission(id, false));
    let failed = false;
    session.on('error', () => {
      failed = true;
    });
    const onAbort = (): void => session.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await session.whenInitialized();
      if (signal.aborted)
        throw new ExecutionError('cancelled', 'The run was cancelled', { usage: spent() });
      const turn = await session.submit(request.input);
      const result = await turn.completed.catch((error: unknown) => {
        if (signal.aborted)
          throw new ExecutionError('cancelled', 'The run was cancelled', { usage: spent() });
        const failure = modelFailure('agent.turn', error);
        // A turn can reject for causes that are not the model, so only a recognized kind names it.
        throw failure.known
          ? new ExecutionError('failed', 'The model call failed', {
              reason: failure.reason,
              usage: spent(),
            })
          : new ExecutionError('failed', 'The agent run did not complete', { usage: spent() });
      });
      if (signal.aborted)
        throw new ExecutionError('cancelled', 'The run was cancelled', { usage: spent() });
      if (failed || result.interrupted) {
        throw new ExecutionError('failed', 'The agent run did not complete', { usage: spent() });
      }
      // An input past the model's window is refused before any call, and the notice saying so is no answer.
      if (session.getSession().getHistory().at(-1)?.metadata?.['contextOverflow'] === true) {
        throw new ExecutionError('failed', 'The input is too long for the model', {
          reason: 'agent.turn/input-too-long',
          usage: spent(),
        });
      }
      const cut = reachedLengthBound(lastReply);
      // Where the model wrote nothing, the session answers with a notice of its own, which is no answer.
      const wrote = typeof lastReply?.content === 'string' && lastReply.content.trim() !== '';
      if (cut && !wrote) throw nothingWithinBound('agent.turn', spent());
      return {
        result: {
          output: wrote ? result.response : '',
          ...(cut ? { cut: true } : {}),
        },
        usage: spent(),
      };
    } finally {
      signal.removeEventListener('abort', onAbort);
      await session.shutdown();
    }
  }
}
