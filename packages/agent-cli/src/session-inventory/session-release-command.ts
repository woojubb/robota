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
 * running there, so it is asked at the terminal itself, never answered from a pipe or by a flag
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

import { nameForTerminal, writeErrorText, writeText } from '../terminal-output/for-person.js';
import { confirmAtTerminal } from './terminal-confirmation.js';

import type { ISecretTerminalSession } from '../devices/secret-terminal.js';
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
  /** Asks the user, `undefined` when nobody answered; at this process's terminal by default. */
  readonly confirm?: (question: string) => Promise<boolean | undefined>;
  /** Opens that terminal, where `confirm` is not given; the one a secret is typed at by default. */
  readonly openTerminal?: () => ISecretTerminalSession | undefined;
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
  return ` (pid ${owner.pid}${owner.hostname === undefined ? '' : ` on ${nameForTerminal(owner.hostname)}`})`;
}

/** `" (HOST)"`, when the marker names its machine. */
function machineText(holder: IProcessMarkerHolder): string {
  const hostname = holder.owner?.hostname;
  return hostname === undefined ? '' : ` (${nameForTerminal(hostname)})`;
}

/** Runs `session release`; resolves to the exit code. */
export async function runSessionReleaseCommand(
  argv: readonly string[],
  options: ISessionReleaseCommandOptions,
): Promise<number> {
  const write = options.write ?? writeText;
  const writeError = options.writeError ?? writeErrorText;
  const confirm =
    options.confirm ??
    ((question: string) =>
      confirmAtTerminal(question, 'Remove the writer marker? [y/N] ', options.openTerminal));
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
  const unknownOwner = (where: string, holder: IProcessMarkerHolder): string =>
    `Session ${id} ${where} may be open on another machine${machineText(holder)}, which this one cannot check`;
  const refuseUnknown = (where: string, holder: IProcessMarkerHolder): void => {
    writeError(
      `${unknownOwner(where, holder)}. Close it there; if it is not open there, release it with: ` +
        `${cliName} session release ${id} --force\n`,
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
      if (!force) {
        refuseUnknown(where, holder);
        continue;
      }
      const question =
        `${unknownOwner(where, holder)}.\r\n` +
        'A writer that still runs there, and child processes it started, go on working after the ' +
        'release. Stop them first; releasing the marker does not stop them.';
      const confirmed = await confirm(question);
      if (confirmed === undefined) {
        // Whoever left the question wants the command to stop, so no other marker is looked at.
        writeError(
          `The question was not answered. Session ${id} ${where} was not released, and nothing was done after that.\n`,
        );
        return 1;
      }
      if (!confirmed) {
        writeError(`Session ${id} ${where} was not released.\n`);
        exitCode = 1;
        continue;
      }
    }
    // Only an unknown holder passed the question. A replacement for a gone writer has no consent.
    const confirmedUnknown = holder.liveness === 'unknown';
    const removed = markers.remove(id, { force: confirmedUnknown });
    if (removed.status !== 'held') {
      write(
        holder.liveness === 'gone'
          ? `Released session ${id} ${where}: its writer${processText(holder)} had ended.\n`
          : `Released session ${id} ${where}.\n`,
      );
    } else if (removed.holder.liveness === 'alive') {
      // A process took the id between the look and the removal.
      refuseRunning(where, removed.holder);
    } else if (!confirmedUnknown) {
      refuseUnknown(where, removed.holder);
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
