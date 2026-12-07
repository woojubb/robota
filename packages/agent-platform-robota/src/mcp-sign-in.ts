import type { IMCPHttpEgress } from '@robota-sdk/agent-mcp';
import {
  ExecutionError,
  type ICapabilityExecutor,
  type IExecutionContext,
  type TExecutionOutcome,
} from '@robota-sdk/agent-platform';

import { egressFetch } from './egress-fetch.js';
import type { IMcpSignInRequest } from './mcp-connection.js';
import { MCP_SIGN_IN, finishOAuthSignIn } from './mcp-oauth.js';

/** Exchanges a kept code through the same network agent runs reach MCP servers through. */
export class McpSignInExecutor implements ICapabilityExecutor<
  IMcpSignInRequest,
  { connection: string; signedIn: true }
> {
  readonly capability = MCP_SIGN_IN;

  constructor(private readonly egress: (() => IMCPHttpEgress) | undefined) {}

  isAvailable(): boolean {
    return this.egress !== undefined;
  }

  async execute(
    request: IMcpSignInRequest,
    _signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<{ connection: string; signedIn: true }>> {
    if (!this.egress)
      throw new ExecutionError('unavailable', 'This executor cannot reach MCP servers', {
        reason: 'agent.run/mcp-unsupported',
      });
    await finishOAuthSignIn(request.connection, context, egressFetch(this.egress));
    return {
      result: { connection: request.connection, signedIn: true },
      usage: { units: 1, detail: {}, status: 'reported' },
    };
  }
}
