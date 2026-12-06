import { assembleProduct } from '@robota-sdk/agent-product';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

import {
  AGENT_TURN,
  type IAgentTurnRequest,
  type IAgentTurnResult,
  type IUsage,
} from '../../contracts/index.js';
import { ExecutionError, type ICapabilityExecutor } from '../../application/ports.js';

export interface IRobotaAgentTurnConfig {
  /** OpenAI-compatible Chat Completions base URL, including its API prefix. */
  baseURL?: string;
  apiKey?: string;
  timeoutMs?: number;
}

const DEFAULT_INSTRUCTIONS = 'You are a helpful assistant. Answer directly and briefly.';
const MAX_TURNS = 4;
const DEFAULT_OUTPUT_TOKENS = 1024;

/** One agent turn on a Robota session with no local tools: the credential stays here, the caller supplies text. */
export class RobotaAgentTurn implements ICapabilityExecutor {
  readonly capability = AGENT_TURN;

  constructor(private readonly config: IRobotaAgentTurnConfig) {}

  isAvailable(): boolean {
    return typeof this.config.apiKey === 'string' && this.config.apiKey.length > 0;
  }

  async execute(
    raw: unknown,
    signal: AbortSignal,
  ): Promise<{ result: IAgentTurnResult; usage: IUsage }> {
    const request = raw as IAgentTurnRequest & { model: string };
    if (!this.isAvailable())
      throw new ExecutionError('provider_unavailable', 'No provider credential is configured');
    const provider = new OpenAIProvider({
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
    let failed = false;
    session.on('error', () => {
      failed = true;
    });
    const onAbort = (): void => session.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await session.whenInitialized();
      const result = await (await session.submit(request.input)).completed;
      if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
      if (failed || result.interrupted)
        throw new ExecutionError('execution_failed', 'The agent run did not complete');
      const records = session.getSessionUsage();
      const promptTokens = records.reduce((sum, record) => sum + record.promptTokens, 0);
      const completionTokens = records.reduce((sum, record) => sum + record.completionTokens, 0);
      const usage: IUsage =
        records.length === 0
          ? { units: 0, detail: {}, status: 'unknown' }
          : {
              units: promptTokens + completionTokens,
              detail: { promptTokens, completionTokens },
              status: 'reported',
            };
      return { result: { output: result.response }, usage };
    } finally {
      signal.removeEventListener('abort', onAbort);
      await session.shutdown();
    }
  }
}
