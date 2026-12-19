import type { TReportError } from '../../application/ports.js';
import { COMMAND_PROTOCOL_VERSION } from '../../contracts/internal.js';
import { DomainError } from '../../kernel/errors.js';
import { readJson } from '../../kernel/body.js';
import { secretsEqual } from '../../kernel/ids.js';

import {
  COMMANDS,
  type ICommandGrant,
  type ICommandRequest,
  type ICommandTargets,
  type TFace,
} from './commands.js';
import type { TCommandReply } from './client.js';

const STATUS: Partial<Record<DomainError['code'], number>> = {
  unauthenticated: 401,
  forbidden: 403,
  unsupported_command: 400,
  payload_too_large: 413,
};

/** Larger than any gateway body or executor result the kit produces, small enough to bound a host's memory. */
export const MAX_COMMAND_BYTES = 1024 * 1024;

/**
 * A data host's endpoint: one versioned command in, one reply out. Each grant's tokens open only its
 * faces. Domain refusals travel as replies (422) so the caller rethrows them unchanged.
 */
export function createCommandHandler(
  targets: Partial<ICommandTargets>,
  options: { grants: readonly ICommandGrant[]; report?: TReportError; maxBodyBytes?: number },
) {
  if (options.grants.length === 0) throw new Error('A command endpoint needs at least one grant');
  for (const grant of options.grants) {
    if (grant.tokens.length === 0 || grant.tokens.some((token) => token.length < 16)) {
      throw new Error('Command tokens must be given and at least 16 characters long');
    }
  }
  const facesFor = async (req: Request): Promise<Set<TFace>> => {
    const presented = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
    const faces = new Set<TFace>();
    for (const grant of options.grants) {
      for (const token of grant.tokens) {
        if (await secretsEqual(presented, token)) for (const face of grant.faces) faces.add(face);
      }
    }
    return faces;
  };

  return async (req: Request): Promise<Response> => {
    try {
      const faces = await facesFor(req);
      if (faces.size === 0) throw new DomainError('unauthenticated', 'Invalid command token');
      const call = (await readJson(req, options.maxBodyBytes ?? MAX_COMMAND_BYTES).catch(
        (error: unknown) => {
          if (error instanceof DomainError && error.code === 'payload_too_large') throw error;
          return undefined;
        },
      )) as ICommandRequest | undefined;
      if (!call || call.v !== COMMAND_PROTOCOL_VERSION) {
        throw new DomainError(
          'unsupported_command',
          `This host speaks command protocol ${COMMAND_PROTOCOL_VERSION}`,
        );
      }
      const spec = Object.hasOwn(COMMANDS, call.op)
        ? COMMANDS[call.op as keyof typeof COMMANDS]
        : undefined;
      const target = spec
        ? (targets[spec.face] as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)
        : undefined;
      if (!spec || !target)
        throw new DomainError('unsupported_command', `Unknown command ${String(call.op)}`);
      if (!faces.has(spec.face))
        throw new DomainError('forbidden', `This token does not open ${spec.face}`);
      const parsed = spec.input.safeParse(call.input ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new DomainError(
          'invalid_request',
          `${call.op} ${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`,
        );
      }
      const input = parsed.data as Record<string, unknown>;
      const result = await target[spec.method]?.(...spec.args.map((arg) => input[arg]));
      const reply: TCommandReply = { result: result === undefined ? null : result };
      return Response.json(reply);
    } catch (error) {
      if (error instanceof DomainError) {
        const { code, message, detail } = error;
        const reply: TCommandReply = { error: { code, message, ...detail } };
        return Response.json(reply, { status: STATUS[code] ?? 422 });
      }
      options.report?.(error, 'data host');
      return Response.json(
        { error: { code: 'internal', message: 'Command failed' } },
        { status: 500 },
      );
    }
  };
}
