import { DomainError, ERROR_CODES, type TErrorCode } from '../../kernel/errors.js';
import { COMMAND_METHODS, type ICommandTargets, type TCommandTarget } from './commands.js';

/** The wire shape of a served command: a result, or a domain error the caller should see as such. */
export type TCommandReply = { result: unknown } | { error: { code: TErrorCode; message: string } };

/**
 * Objects that forward every command to the data host. They implement the same interfaces as the real
 * ones, so a gateway or executor cannot tell where the data lives.
 */
export function createCommandClients(send: (body: string) => Promise<Response>): ICommandTargets {
  const client = (target: TCommandTarget): unknown => {
    const object: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const method of COMMAND_METHODS[target]) {
      object[method] = async (...args) => {
        const response = await send(JSON.stringify({ target, method, args }));
        if (!response.ok && response.status !== 422)
          throw new Error(`Command ${target}.${method} failed with ${response.status}`);
        const reply = (await response.json()) as TCommandReply;
        if ('error' in reply) {
          const code = ERROR_CODES.includes(reply.error.code) ? reply.error.code : 'internal';
          throw new DomainError(code, reply.error.message);
        }
        return reply.result === null ? undefined : reply.result;
      };
    }
    return object;
  };
  return {
    directory: client('directory') as ICommandTargets['directory'],
    ledger: client('ledger') as ICommandTargets['ledger'],
  };
}
