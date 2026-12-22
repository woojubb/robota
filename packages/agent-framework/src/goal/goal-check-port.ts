/**
 * What a host lends the goal loop so a goal's requirements are established by the host and not by
 * the agent's word. The framework decides what to run and what the results mean; the port only reads
 * the source and runs one command.
 */

import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type { IGoalCheckResult, IGoalSource } from '@robota-sdk/agent-interface/session';

export interface IGoalCheckPort {
  /** The commit and working tree now; undefined where there is no repository or no commit yet. */
  readSource(signal: AbortSignal): Promise<IGoalSource | undefined>;
  /** Runs one command as the session's own shell commands run: same shell, sandbox and environment. */
  runCheck(command: string, signal: AbortSignal): Promise<Omit<IGoalCheckResult, 'command'>>;
}

export interface IGoalCheckPortContext {
  cwd: string;
  sandboxClient?: ISandboxClient;
  /** The shell the product selected; absent, the platform's own. */
  shellExecutable?: string;
}
