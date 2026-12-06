import type {
  IDirectory,
  IRunEvents,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
} from '../../application/services.js';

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
  args: readonly string[];
};
const op = <F extends TFace>(
  face: F,
  method: keyof ICommandTargets[F] & string,
  args: readonly string[],
): TOp<F> => ({
  face,
  method,
  args,
});

/** Every operation by name, with the names its arguments travel under. */
export const COMMANDS = {
  'directory.createProject': op('directory', 'createProject', ['name', 'limits']),
  'directory.listProjects': op('directory', 'listProjects', []),
  'directory.getProject': op('directory', 'getProject', ['id']),
  'directory.setLimits': op('directory', 'setLimits', ['id', 'limits']),
  'directory.setStatus': op('directory', 'setStatus', ['id', 'status']),
  'directory.issueKey': op('directory', 'issueKey', ['projectId', 'label']),
  'directory.listKeys': op('directory', 'listKeys', ['projectId']),
  'directory.revokeKey': op('directory', 'revokeKey', ['projectId', 'keyId']),
  'directory.resolveKey': op('directory', 'resolveKey', ['secret']),
  'intake.admit': op('intake', 'admit', ['input']),
  'intake.get': op('intake', 'get', ['projectId', 'runId']),
  'intake.watch': op('intake', 'watch', ['projectId', 'runId', 'waitMs']),
  'intake.list': op('intake', 'list', ['projectId', 'options']),
  'intake.cancel': op('intake', 'cancel', ['projectId', 'runId']),
  'intake.usage': op('intake', 'usage', ['projectId']),
  'execution.claim': op('execution', 'claim', ['ref', 'owner', 'leaseMs']),
  'execution.heartbeat': op('execution', 'heartbeat', ['ref', 'owner', 'leaseMs']),
  'execution.settle': op('execution', 'settle', ['ref', 'owner', 'settlement']),
  'recovery.recover': op('recovery', 'recover', ['limit']),
  'events.readEvents': op('events', 'readEvents', ['after', 'limit']),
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
