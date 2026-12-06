import { assembleProduct } from '@robota-sdk/agent-product';
import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

import type { IExecutionRequest, IExecutionResult, IRunExecutor } from './types.js';
import { ExecutionError } from './types.js';

export interface IRobotaExecutorConfig {
  /** OpenAI-compatible Chat Completions base URL, including its API prefix. */
  baseURL?: string;
  apiKey?: string;
  timeoutMs?: number;
}

const DEFAULT_INSTRUCTIONS = 'You are a helpful assistant. Answer directly and briefly.';
const MAX_TURNS = 4;
const DEFAULT_OUTPUT_TOKENS = 1024;

/**
 * Runs one turn on a Robota session with no local tools: the credential stays on this server and the
 * caller supplies text only.
 */
export class RobotaExecutor implements IRunExecutor {
  readonly kind = 'robota';

  constructor(private readonly config: IRobotaExecutorConfig) {}

  isAvailable(): boolean {
    return typeof this.config.apiKey === 'string' && this.config.apiKey.length > 0;
  }

  async execute(request: IExecutionRequest, signal: AbortSignal): Promise<IExecutionResult> {
    if (!this.isAvailable()) {
      throw new ExecutionError('provider_unavailable', 'No provider credential is configured');
    }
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
      const handle = await session.submit(request.input);
      const result = await handle.completed;
      if (signal.aborted) throw new ExecutionError('cancelled', 'The run was cancelled');
      if (failed || result.interrupted) {
        throw new ExecutionError('execution_failed', 'The agent run did not complete');
      }
      const records = session.getSessionUsage();
      const usage =
        records.length === 0
          ? { promptTokens: 0, completionTokens: 0, status: 'unknown' as const }
          : {
              promptTokens: records.reduce((sum, record) => sum + record.promptTokens, 0),
              completionTokens: records.reduce((sum, record) => sum + record.completionTokens, 0),
              status: 'reported' as const,
            };
      return { output: result.response, usage };
    } finally {
      signal.removeEventListener('abort', onAbort);
      await session.shutdown();
    }
  }
}
