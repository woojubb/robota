import { DomainError } from '../../kernel/errors.js';
import { secretsEqual } from '../../kernel/ids.js';
import { serveCommand, type ICommandCall, type ICommandTargets } from './commands.js';
import type { TCommandReply } from './client.js';

/**
 * The data host's endpoint: one JSON command in, one JSON reply out. Domain errors travel as 422 replies.
 * It grants full control of every project, so it opens only to the internal token and is never public.
 */
export function createCommandHandler(
  targets: ICommandTargets,
  options: { token: string; report?: (error: unknown, context: string) => void },
) {
  if (options.token.length < 16)
    throw new Error('The command endpoint needs a token of at least 16 characters');
  return async (req: Request): Promise<Response> => {
    const presented = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!(await secretsEqual(presented, options.token))) {
      return Response.json(
        { error: { code: 'unauthenticated', message: 'Invalid token' } },
        { status: 401 },
      );
    }
    try {
      const call = (await req.json()) as ICommandCall;
      const reply: TCommandReply = { result: await serveCommand(targets, call) };
      return Response.json(reply);
    } catch (error) {
      if (error instanceof DomainError) {
        const reply: TCommandReply = { error: { code: error.code, message: error.message } };
        return Response.json(reply, { status: 422 });
      }
      options.report?.(error, 'data host');
      return Response.json(
        { error: { code: 'internal', message: 'Command failed' } },
        { status: 500 },
      );
    }
  };
}
