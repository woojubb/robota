import type { IRunUsage } from '../contracts/index.js';

export interface IExecutionRequest {
  input: string;
  instructions?: string;
  model: string;
  maxOutputTokens?: number;
}

export interface IExecutionResult {
  output: string;
  usage: IRunUsage;
}

/** Why a turn did not produce an answer, in terms the caller can act on. */
export class ExecutionError extends Error {
  constructor(
    readonly code: 'provider_unavailable' | 'execution_failed' | 'cancelled',
    message: string,
  ) {
    super(message);
    this.name = 'ExecutionError';
  }
}

/** Runs one agent turn. The server never holds more than the request for the duration of the turn. */
export interface IRunExecutor {
  readonly kind: string;
  /** False when the provider credential is missing, so admission can refuse before queueing. */
  isAvailable(): boolean;
  execute(request: IExecutionRequest, signal: AbortSignal): Promise<IExecutionResult>;
}
