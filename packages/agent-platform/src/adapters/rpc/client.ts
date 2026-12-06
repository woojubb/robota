import { COMMAND_PROTOCOL_VERSION } from '../../contracts/internal.js';
import { DomainError, ERROR_CODES, type TErrorCode } from '../../kernel/errors.js';
import { COMMANDS, type ICommandTargets, type TFace } from './commands.js';

/** How a host reaches a data host: one JSON command per call, over HTTP or any runtime binding. */
export type TDataLink = (body: string) => Promise<Response>;

/** The wire shape of a reply: a result, or an error the caller should see as itself. */
export type TCommandReply = { result: unknown } | { error: { code: TErrorCode; message: string } };

/**
 * Objects that forward each command to the data host. They implement the same interfaces as the real
 * ones, so a gateway or executor cannot tell where the data lives.
 */
export function createCommandClients(link: TDataLink): ICommandTargets {
  const faces: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
  for (const [name, spec] of Object.entries(COMMANDS)) {
    const face = (faces[spec.face] ??= {});
    face[spec.method] = async (...args) => {
      const input = Object.fromEntries(
        spec.args.map((arg, i) => [arg, args[i]]).filter(([, value]) => value !== undefined),
      );
      const response = await link(JSON.stringify({ v: COMMAND_PROTOCOL_VERSION, op: name, input }));
      let reply: TCommandReply | undefined;
      try {
        reply = (await response.json()) as TCommandReply;
      } catch {
        reply = undefined;
      }
      if (reply && 'error' in reply) {
        const code = ERROR_CODES.includes(reply.error.code) ? reply.error.code : 'internal';
        throw new DomainError(code, reply.error.message);
      }
      if (!response.ok || !reply) throw new Error(`Command ${name} failed with ${response.status}`);
      return reply.result === null ? undefined : reply.result;
    };
  }
  return faces as unknown as Record<TFace, never> as unknown as ICommandTargets;
}
