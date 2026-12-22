/**
 * What a host lends the goal loop so a goal's requirements are established by the host and not by
 * the agent's word. The framework decides what to run and what the results mean; the port only reads
 * the source and runs one command.
 */

import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type { IGoalCheckResult, IGoalSource } from '@robota-sdk/agent-interface/session';

/** The source, with what the framework needs to judge it beside what it records. */
export interface IGoalSourceReading {
  readonly source: IGoalSource;
  /** Paths whose content the commit does not hold; empty exactly when `source.committed`. */
  readonly uncommitted: readonly string[];
  /** The git settings it was read with, each with a digest of its value; absent where the host has none. */
  readonly settings?: Readonly<Record<string, string>>;
}

export interface IGoalCheckPort {
  /**
   * The commit and working tree now, submodules included; undefined where there is no repository or
   * no commit yet. Throws, with git's own words, when there is one that cannot be read. With
   * `settings`, it also throws, before git can run or reach anything they name, when the repository's
   * git settings are no longer those.
   */
  readSource(
    signal: AbortSignal,
    settings?: Readonly<Record<string, string>>,
  ): Promise<IGoalSourceReading | undefined>;
  /** Whether `commit` was already part of the history that ends at `tip`. */
  isPartOf(commit: string, tip: string, signal: AbortSignal): Promise<boolean>;
  /** Runs one command as the session's own shell commands run: same shell, sandbox and environment. */
  runCheck(command: string, signal: AbortSignal): Promise<Omit<IGoalCheckResult, 'command'>>;
}

export interface IGoalCheckPortContext {
  cwd: string;
  sandboxClient?: ISandboxClient;
  /** The shell the product selected; absent, the platform's own. */
  shellExecutable?: string;
}
