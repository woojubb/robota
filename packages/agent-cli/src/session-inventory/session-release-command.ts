/**
 * `session release <id> [--force]` — the user's way to remove a session's writer marker.
 *
 * Every process that opens a session holds its writer marker beside the records: a file it keeps
 * locked for as long as the session is open. A marker whose holder ended is nobody's, and the next
 * opener takes it on its own. What stands in the way is a marker whose lock this machine cannot see
 * (one another machine left in a store both share, or a file that is no marker, which any program of
 * the same user can plant), and this is its remedy.
 *
 * Without `--force` only a marker whose holder is gone is removed. `--force` also removes one whose
 * holder cannot be checked from here, which takes the fence away from a writer that may still be
 * running there, so it is asked on the controlling terminal, never from standard input or a flag
 * alone: an agent or a script cannot answer it. A marker whose holder runs on this machine is never
 * removed, forced or not: the answer names the process to stop. The command is the user's own, never
 * a model-invocable command.
 */

import { join } from 'node:path';

import { getWorkspaceProjectStateStorage } from '@robota-sdk/agent-framework';
import { projectSessionClaimsDirectory } from '@robota-sdk/agent-framework/node';
import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';
import { isSafeSessionId } from '@robota-sdk/agent-session';
import { SESSION_CLAIMS_DIRECTORY } from '@robota-sdk/agent-session/node';

import { openSecretTerminal } from '../devices/secret-terminal.js';
import { isYes } from '../remote-control/operator-approval.js';

import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { IProcessMarkerHolder } from '@robota-sdk/agent-core';
import type { TWorkspaceProjectAccess } from '@robota-sdk/agent-framework';

/** Where a session store keeps its writer markers, named for the user. */
export interface ISessionClaimsLocation {
  readonly label: 'your session store' | "this project's session store";
  readonly directory: string;
}

export interface ISessionReleaseCommandOptions {
  readonly cliName: string;
  /** The claims directories to look in: the user's store's, and the trusted project's when there is one. */
  readonly locations: readonly ISessionClaimsLocation[];
  /** Whether standard input and output are a terminal; read from the process by default. */
  readonly isTTY?: boolean;
  /** Asks the user on the controlling terminal; reads the terminal by default. */
  readonly confirm?: (question: string) => Promise<boolean>;
  readonly write?: (text: string) => void;
  readonly writeError?: (text: string) => void;
}

const USAGE = (cliName: string): string =>
  `Usage: ${cliName} session release <session-id> [--force]\n`;

/**
 * Where this product keeps writer markers for the workspace: the user's own store's claims, and the
 * trusted project's store's claims, reached through its authority-gated state facet.
 */
export function productSessionClaimsLocations(
  runtime: ICliRuntimeContext,
  projectAccess: TWorkspaceProjectAccess,
): readonly ISessionClaimsLocation[] {
  const user: ISessionClaimsLocation = {
    label: 'your session store',
    directory: join(runtime.layout.userPaths.sessions, SESSION_CLAIMS_DIRECTORY),
  };
  if (projectAccess.status !== 'trusted') return [user];
  return [
    user,
    {
      label: "this project's session store",
      directory: projectSessionClaimsDirectory(
        getWorkspaceProjectStateStorage(projectAccess.authority, 'sessions'),
      ),
    },
  ];
}

/** `" (pid N on HOST)"`, as far as the marker names its holder. */
function processText(holder: IProcessMarkerHolder): string {
  const owner = holder.owner;
  if (owner === undefined) return '';
  return ` (pid ${owner.pid}${owner.hostname === undefined ? '' : ` on ${owner.hostname}`})`;
}

/** `" (HOST)"`, when the marker names its machine. */
function machineText(holder: IProcessMarkerHolder): string {
  const hostname = holder.owner?.hostname;
  return hostname === undefined ? '' : ` (${hostname})`;
}

/** Asks on the controlling terminal; no interactive terminal, Ctrl-C or EOF mean no. */
async function confirmOnTerminal(question: string): Promise<boolean> {
  const terminal = openSecretTerminal();
  if (terminal === undefined) return false;
  try {
    return await terminal.run(async (io) => {
      io.write(`${question}\r\n`);
      return isYes(await io.readLine('Remove the writer marker? [y/N] ', { echo: true }));
    });
  } catch {
    return false;
  }
}

/** Runs `session release`; resolves to the exit code. */
export async function runSessionReleaseCommand(
  argv: readonly string[],
  options: ISessionReleaseCommandOptions,
): Promise<number> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const writeError = options.writeError ?? ((text: string) => void process.stderr.write(text));
  const { cliName } = options;
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    write(USAGE(cliName));
    return 0;
  }
  const [id, ...flags] = argv;
  const force = flags.includes('--force');
  if (
    id === undefined ||
    !isSafeSessionId(id) ||
    flags.some((flag) => flag !== '--force') ||
    new Set(flags).size !== flags.length
  ) {
    writeError(USAGE(cliName));
    return 1;
  }
  const standing = options.locations.flatMap((location) => {
    const markers = createProcessMarkers(location.directory);
    const state = markers.inspect(id);
    return state.status === 'held' ? [{ location, markers, holder: state.holder }] : [];
  });
  if (standing.length === 0) {
    write(`Session ${id} has no writer marker; nothing to release.\n`);
    return 0;
  }
  // Only a marker whose holder cannot be checked from here is released by force, and that is asked.
  if (
    force &&
    standing.some(({ holder }) => holder.liveness === 'unknown') &&
    !(options.isTTY ?? (process.stdin.isTTY === true && process.stdout.isTTY === true))
  ) {
    writeError(
      `${cliName} session release --force needs an interactive terminal and your confirmation, since ` +
        `it can take the fence away from a writer that still runs. Run it yourself: ` +
        `${cliName} session release ${id} --force\n`,
    );
    return 1;
  }
  let exitCode = 0;
  /** A holder that runs on this machine: nothing releases its marker, so the answer names it. */
  const refuseRunning = (where: string, holder: IProcessMarkerHolder): void => {
    writeError(
      `Session ${id} ${where} is open in another process${processText(holder)} that runs on this ` +
        `machine, so it cannot be released${force ? ', with --force either' : ''}. ` +
        'Close the session there, or stop that process.\n',
    );
    exitCode = 1;
  };
  for (const { location, markers, holder } of standing) {
    const where = `in ${location.label}`;
    if (holder.liveness === 'alive') {
      refuseRunning(where, holder);
      continue;
    }
    if (holder.liveness === 'unknown') {
      const may = `Session ${id} ${where} may be open on another machine${machineText(holder)}, which this one cannot check`;
      if (!force) {
        writeError(
          `${may}. Close it there; if it is not open there, release it with: ` +
            `${cliName} session release ${id} --force\n`,
        );
        exitCode = 1;
        continue;
      }
      const question =
        `${may}.\r\n` +
        'A writer that still runs there, and child processes it started, go on working after the ' +
        'release. Stop them first; releasing the marker does not stop them.';
      if (!(await (options.confirm ?? confirmOnTerminal)(question))) {
        writeError(`Session ${id} ${where} was not released.\n`);
        exitCode = 1;
        continue;
      }
    }
    const removed = markers.remove(id, { force });
    if (removed.status !== 'held') {
      write(
        holder.liveness === 'gone'
          ? `Released session ${id} ${where}: its writer${processText(holder)} had ended.\n`
          : `Released session ${id} ${where}.\n`,
      );
    } else if (removed.holder.liveness === 'alive') {
      // A process took the id between the look and the removal.
      refuseRunning(where, removed.holder);
    } else {
      writeError(
        `Session ${id} ${where} was not released: what stands at its marker's place in ` +
          `${location.directory} is not a marker this command can remove. Remove it yourself if you ` +
          'are sure no session uses it.\n',
      );
      exitCode = 1;
    }
  }
  return exitCode;
}
