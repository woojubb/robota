import { DomainError } from '../../kernel/errors.js';
import { serveCommand, type ICommandCall, type ICommandTargets } from './commands.js';
import type { TCommandReply } from './client.js';

/** The data host's endpoint: one JSON command in, one JSON reply out. Domain errors travel as 422 replies. */
export function createCommandHandler(targets: ICommandTargets) {
  return async (req: Request): Promise<Response> => {
    try {
      const call = (await req.json()) as ICommandCall;
      const reply: TCommandReply = { result: await serveCommand(targets, call) };
      return Response.json(reply);
    } catch (error) {
      if (error instanceof DomainError) {
        const reply: TCommandReply = { error: { code: error.code, message: error.message } };
        return Response.json(reply, { status: 422 });
      }
      console.error('command failed', error instanceof Error ? error.message : 'unknown error');
      return Response.json(
        { error: { code: 'internal', message: 'Command failed' } },
        { status: 500 },
      );
    }
  };
}
