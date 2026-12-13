import type { IAIProvider } from '@robota-sdk/agent-core';
import { assembleProduct } from '@robota-sdk/agent-product';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

import { ExecutionError, type ICapabilityExecutor, type IUsage } from '@robota-sdk/agent-platform';

import { AGENT_TURN, type IAgentTurnResult, type IAgentTurnRunRequest } from './agent-turn.js';
import { modelFailure } from './model-failure.js';

export interface IRobotaAgentTurnConfig {
  /** OpenAI-compatible Chat Completions base URL, including its API prefix. */
  baseURL?: string;
  apiKey?: string;
  timeoutMs?: number;
  /**
   * Bring any Robota provider instead of the OpenAI-compatible default; it receives the run's model.
   * With it, `apiKey` and `baseURL` are not used and availability is the factory's own business.
   */
  createProvider?: (model: string) => IAIProvider;
}

const DEFAULT_INSTRUCTIONS = 'You are a helpful assistant. Answer directly and briefly.';
const MAX_TURNS = 4;
const DEFAULT_OUTPUT_TOKENS = 1024;

/** One agent turn on a Robota session with no local tools: the credential stays here, the caller supplies text. */
export class RobotaAgentTurn implements ICapabilityExecutor<
  IAgentTurnRunRequest,
  IAgentTurnResult
> {
  readonly capability = AGENT_TURN;

  constructor(private readonly config: IRobotaAgentTurnConfig) {}

  isAvailable(): boolean {
    return (
      this.config.createProvider !== undefined ||
      (typeof this.config.apiKey === 'string' && this.config.apiKey.length > 0)
    );
  }

  async execute(
    request: IAgentTurnRunRequest,
    signal: AbortSignal,
  ): Promise<{ result: IAgentTurnResult; usage: IUsage }> {
    if (!this.isAvailable())
      throw new ExecutionError('unavailable', 'No provider credential is configured');
    const provider =
      this.config.createProvider?.(request.model) ??
      new OpenAIProvider({
        apiKey: this.config.apiKey,
        defaultModel: request.model,
        ...(this.config.baseURL !== undefined ? { baseURL: this.config.baseURL } : {}),
        apiSurface: 'chat-completions',
        timeout: this.config.timeoutMs ?? 120_000,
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
        cwd: '/run',
        provider,
        model: request.model,
        bare: true,
        defaultTools: [],
        maxTurns: MAX_TURNS,
        maxOutputTokens: request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
        systemPrompt: request.instructions ?? DEFAULT_INSTRUCTIONS,
        deniedTools: ['report_goal_status', 'report_loop_decision', 'peer_send_file'],
        allowedTools: [],
      },
    });
    session.on('permission_request', ({ id }) => session.resolvePermission(id, false));
    const spent = (): IUsage => {
      const records = session.getSessionUsage();
      const promptTokens = records.reduce((sum, record) => sum + record.promptTokens, 0);
      const completionTokens = records.reduce((sum, record) => sum + record.completionTokens, 0);
      return records.length === 0
        ? { units: 0, detail: {}, status: 'unknown' }
        : {
            units: promptTokens + completionTokens,
            detail: { promptTokens, completionTokens },
            status: 'reported',
          };
    };
    let failed = false;
    session.on('error', () => {
      failed = true;
    });
    const onAbort = (): void => session.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await session.whenInitialized();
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
      return { result: { output: result.response }, usage: spent() };
    } finally {
      signal.removeEventListener('abort', onAbort);
      await session.shutdown();
    }
  }
}
