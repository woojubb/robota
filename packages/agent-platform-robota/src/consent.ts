import { ExecutionError, type IExecutionContext } from '@robota-sdk/agent-platform';

import { CONSENT_ATTENTION, unionScopes } from './mcp-oauth.js';

/** The part of a segment's hosted tools step-up needs: which server each tool is on, and the call. */
interface IHostedCalls {
  tools: readonly { name: string; server: string }[];
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }>;
}

/**
 * Step-up consent for a segment's signed-in connections: when one of their servers refuses a request
 * for want of scope, the connection is noted as asking for more consent (what was granted together with
 * what is asked, so the next sign-in requests both), and the refusal is named for people to act on.
 */
export function watchConsent(
  context: Pick<IExecutionContext, 'flagConnection'>,
  /** The signed-in connections of the segment, by name, with the scopes their tokens carry. */
  granted: ReadonlyMap<string, string>,
) {
  const asked = new Map<string, string>();
  const flag = async (server: string): Promise<boolean> => {
    const scope = asked.get(server);
    if (scope === undefined) return false;
    asked.delete(server);
    // A note has room for 1024 characters; scopes past that are left for the next refusal to name.
    let detail = '';
    for (const entry of unionScopes(granted.get(server), scope).split(' ')) {
      if (detail.length + entry.length + 1 > 1_024) break;
      detail = detail ? `${detail} ${entry}` : entry;
    }
    await context.flagConnection(server, { reason: CONSENT_ATTENTION, detail });
    return true;
  };
  return {
    onScopeChallenge(server: string, scope: string): void {
      if (granted.has(server)) asked.set(server, unionScopes(asked.get(server), scope));
    },
    /** After a failed connect: the first connection that asked for consent fails the run by its name. */
    async failure(): Promise<ExecutionError | undefined> {
      for (const server of [...asked.keys()]) {
        if (await flag(server))
          return new ExecutionError(
            'failed',
            `MCP server "${server}" asks for more consent; sign it in again`,
            { reason: 'agent.run/connection-needs-consent' },
          );
      }
      return undefined;
    },
    /** Tool calls that a server refused for want of scope come back to the agent saying so. */
    wrap<T extends IHostedCalls>(hosted: T): T {
      return {
        ...hosted,
        call: async (name, args, signal) => {
          const result = await hosted.call(name, args, signal);
          const tool = hosted.tools.find((entry) => entry.name === name);
          if (tool && (await flag(tool.server)))
            return {
              text: `MCP server "${tool.server}" asks for more consent before this tool can run. Nothing was done; the project owner has to sign the connection in again.`,
              isError: true,
            };
          return result;
        },
      };
    },
  };
}
