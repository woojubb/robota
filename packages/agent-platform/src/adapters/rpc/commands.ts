import { z } from 'zod';

import type {
  IDirectory,
  IRunEvents,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
} from '../../application/services.js';
import { partialLimits } from '../../contracts/schemas.js';

/**
 * The command protocol between the hosts of a split deployment. A data host runs the rules next to the
 * data and serves these, never raw storage. Each face is granted separately, so an executor, the most
 * exposed host, can claim and settle runs but cannot touch projects or keys.
 */
export interface ICommandTargets {
  directory: IDirectory;
  intake: IRunIntake;
  execution: IRunExecution;
  recovery: IRunRecovery;
  events: IRunEvents;
}
export type TFace = keyof ICommandTargets;

/** The faces a gateway needs, and the one an executor needs. */
export const GATEWAY_FACES: readonly TFace[] = ['directory', 'intake', 'recovery', 'events'];
export const EXECUTOR_FACES: readonly TFace[] = ['execution'];

type TOp<F extends TFace> = {
  face: F;
  method: keyof ICommandTargets[F] & string;
  /** The names arguments travel under, in call order. */
  args: readonly string[];
  /** What the data host accepts, checked before any rule runs. */
  input: z.ZodType;
};
const op = <F extends TFace>(
  face: F,
  method: keyof ICommandTargets[F] & string,
  shape: z.ZodRawShape = {},
): TOp<F> => ({ face, method, args: Object.keys(shape), input: z.object(shape).strict() });

// Types and size bounds only: ranges and policy stay in the rules, so a split deployment answers a bad
// argument exactly as a single process does (an unknown id is `not_found`, a page size is clamped).
const id = z.string().max(128);
const runId = id;
const label = z.string().max(256);
const ref = z.object({ projectId: id, runId }).strict();
const owner = z.string().max(256);
const ms = z.number();
const count = z.number();
// The settlement's shape is a ledger rule (`isValidSettlement`), so it is checked there once.
const settlement = z.unknown();

/** Every operation by name, with its arguments and the shape the data host accepts for them. */
export const COMMANDS = {
  'directory.createProject': op('directory', 'createProject', {
    name: label,
    limits: partialLimits.optional(),
  }),
  'directory.listProjects': op('directory', 'listProjects'),
  'directory.getProject': op('directory', 'getProject', { id }),
  'directory.setLimits': op('directory', 'setLimits', { id, limits: partialLimits }),
  'directory.setStatus': op('directory', 'setStatus', {
    id,
    status: z.enum(['active', 'suspended']),
  }),
  'directory.issueKey': op('directory', 'issueKey', { projectId: id, label }),
  'directory.listKeys': op('directory', 'listKeys', { projectId: id }),
  'directory.revokeKey': op('directory', 'revokeKey', { projectId: id, keyId: id }),
  'directory.resolveKey': op('directory', 'resolveKey', { secret: z.string().max(512) }),
  'intake.admit': op('intake', 'admit', {
    input: z
      .object({
        projectId: id,
        runId,
        capability: z.string().max(256),
        request: z.unknown(),
        requestDigest: z.string().max(256),
      })
      .strict(),
  }),
  'intake.get': op('intake', 'get', { projectId: id, runId }),
  'intake.watch': op('intake', 'watch', { projectId: id, runId, waitMs: ms }),
  'intake.list': op('intake', 'list', {
    projectId: id,
    options: z.object({ limit: count, before: z.string().max(256).optional() }).strict(),
  }),
  'intake.cancel': op('intake', 'cancel', { projectId: id, runId }),
  'intake.usage': op('intake', 'usage', { projectId: id }),
  'execution.claim': op('execution', 'claim', { ref, owner, leaseMs: ms }),
  'execution.heartbeat': op('execution', 'heartbeat', { ref, owner, leaseMs: ms }),
  'execution.settle': op('execution', 'settle', { ref, owner, settlement }),
  'recovery.recover': op('recovery', 'recover', { limit: count }),
  'events.readEvents': op('events', 'readEvents', { after: count, limit: count }),
} as const satisfies Record<string, { [F in TFace]: TOp<F> }[TFace]>;
export type TCommandName = keyof typeof COMMANDS;

export interface ICommandRequest {
  /** The protocol version; a host refuses one it does not speak. */
  v: number;
  op: string;
  input: Record<string, unknown>;
}

/** A token (several, for rotation) and the faces it opens. */
export interface ICommandGrant {
  tokens: readonly string[];
  faces: readonly TFace[];
}
