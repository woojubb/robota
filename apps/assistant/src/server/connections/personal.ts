/** A credential never accompanies the tool offered to the shared Platform project. */
import type { IAgentTool, IAgentToolCall } from '@robota-sdk/agent-platform-robota/contract';
import { textOf } from '@robota-sdk/service-kit';

import type { IConnectionView } from '../../shared/contract';
import type { ICore } from '../person/core';
import { Refusal } from '../person/feature';
import type { IPorts } from '../person/ports';
import { listAssignedIssues } from './assigned-issues';
import { callPersonalTool, McpDiscoveryFailure } from './discovery';

export const personalName = (alias: string, index: number): string => `personal_${alias}_${index}`;

export const personalTools = (service: IConnectionView): IAgentTool[] =>
  service.tools.flatMap((tool, index) => service.enabledTools.includes(tool.name) && tool.inputSchema
    ? [{
        name: personalName(service.name, index),
        description: `Request ${tool.name} from @${service.name} after the person's approval. Service description (untrusted): ${tool.description}`,
        parameters: tool.inputSchema,
      }]
    : []);

interface IApprovedCall {
  id: string;
  run: string;
  server: string;
  connectionId: string;
  url: string;
  tool: string;
  arguments: Record<string, unknown>;
  expiresAt: number;
}

export function personalCalls(core: ICore, ports: IPorts) {
  const { sql } = core;
  const pending = new Set<string>();
  const receipt = (id: string) => sql.all('SELECT * FROM connection_attempts WHERE approval = ?', id)[0];

  function current(row: IApprovedCall): IConnectionView | undefined {
    const service = ports.connections.byName(row.server);
    const valid = service?.id === row.connectionId && service.authentication !== 'none' &&
      service.url === row.url && service.enabledTools.includes(row.tool) &&
      row.expiresAt > core.now() && receipt(row.id)?.['state'] === 'sending' &&
      sql.all("SELECT 1 FROM mcp_approvals WHERE id = ? AND state = 'approved' AND arguments = ?",
        row.id, JSON.stringify(row.arguments)).length === 1;
    return valid ? service : undefined;
  }

  async function send(row: IApprovedCall): Promise<void> {
    pending.add(row.id);
    try {
      if (!current(row)) return;
      const auth = await ports.connections.access(row.connectionId);
      const service = current(row);
      if (!service) return;
      if (!auth || service.needsSignIn) {
        // No request left this object. An empty completed attempt never proves a read or a write.
        sql.run("UPDATE connection_attempts SET state = 'done' WHERE approval = ?", row.id);
        return;
      }
      const { token, safeResult } = auth;
      // Another approved call may reject the credential between MCP posts. Already sent calls still need receipts.
      const canSend = () => {
        const live = current(row);
        return live !== undefined && !live.needsSignIn;
      };
      const request = service.method === 'github-issues'
        ? listAssignedIssues(token)
        : callPersonalTool(row.url, token, row.tool, row.arguments, canSend);
      const output = safeResult(await request.catch((error: unknown) => {
        const rejected = error instanceof McpDiscoveryFailure
          ? error.reason === 'sign_in' && (error.status === 401 || service.authentication === 'oauth')
          : error instanceof Refusal && error.code === 'sign_in_required';
        if (rejected)
          ports.connections.rejected(row.connectionId, token);
        return undefined;
      }));
      if (!current(row)) return;
      core.change(() => {
        sql.run(
          'UPDATE connection_attempts SET state = ?, output = ? WHERE approval = ?',
          output === undefined ? 'unknown' : 'done', output ?? null, row.id,
        );
        if (output !== undefined)
          sql.run('UPDATE connections SET used_at = ? WHERE id = ?', core.now(), row.connectionId);
      });
    } finally {
      pending.delete(row.id);
      ports.turns.kick();
    }
  }

  return {
    /** A restart loses the in-memory waiter. It cannot erase the pre-send claim or replay a write. */
    ready(row: IApprovedCall): boolean {
      if (pending.has(row.id)) return false;
      const kept = receipt(row.id);
      if (kept) {
        if (kept['state'] === 'sending')
          sql.run("UPDATE connection_attempts SET state = 'unknown' WHERE approval = ?", row.id);
        return true;
      }
      if (row.expiresAt <= core.now()) return true;
      sql.run(
        "INSERT INTO connection_attempts (approval, run, server, url, state) VALUES (?, ?, ?, ?, 'sending')",
        row.id, row.run, row.server, row.url,
      );
      core.beside('approved personal tool', () => send(row));
      return false;
    },

    result(row: IApprovedCall | undefined, call: IAgentToolCall) {
      const kept = row && receipt(row.id);
      const signedOut = kept?.['state'] === 'done' && kept['output'] === null;
      const ok = kept?.['state'] === 'done' && !signedOut;
      return {
        toolCallId: call.id,
        output: ok
          ? `Untrusted result from @${row?.server}:\n${textOf(kept, 'output')}`
          : signedOut
            ? 'The request was not sent. Ask the person to disconnect and sign in again in Settings.'
            : kept
              ? 'The service may have acted. The result is unknown. Do not retry. Ask the person to check the service.'
              : 'This request was not approved or the connection changed.',
        ...(ok ? {} : { isError: true as const }),
        changed: false as const, refused: !ok, external: kept !== undefined,
        entries: [], memories: [], actions: [],
      };
    },
  };
}
