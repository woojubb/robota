import type {
  IDirectory,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
} from '../../application/faces.js';

/**
 * The commands a data host serves. A host that owns the data runs the rules next to it and exposes
 * these, never raw storage, so every caller gets the same atomic behavior.
 */
export interface ICommandTargets {
  directory: IDirectory;
  ledger: IRunIntake & IRunExecution & IRunRecovery;
}
export type TCommandTarget = keyof ICommandTargets;

export const COMMAND_METHODS = {
  directory: [
    'createProject',
    'listProjects',
    'getProject',
    'setLimits',
    'setStatus',
    'issueKey',
    'listKeys',
    'revokeKey',
    'resolveKey',
  ],
  ledger: ['admit', 'get', 'list', 'cancel', 'usage', 'claim', 'heartbeat', 'settle', 'recover'],
} as const satisfies { [K in TCommandTarget]: readonly (keyof ICommandTargets[K])[] };

export interface ICommandCall {
  target: TCommandTarget;
  method: string;
  args: unknown[];
}

/** Execute one call against the real objects. Unknown targets and methods are refused. */
export async function serveCommand(targets: ICommandTargets, call: ICommandCall): Promise<unknown> {
  const allowed: readonly string[] | undefined = COMMAND_METHODS[call.target];
  if (!allowed?.includes(call.method)) throw new Error('Unknown command');
  const object = targets[call.target] as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  const result = await object[call.method]?.(...call.args);
  return result === undefined ? null : result;
}
