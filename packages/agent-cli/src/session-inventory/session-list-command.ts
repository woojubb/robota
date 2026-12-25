import type { ICliRuntimeContext } from '../product/runtime-context.js';
import { lstatSync } from 'node:fs';

import { lockedSessionsNotice, scanSessionStore } from '@robota-sdk/agent-framework';
import { admitLocalPeerDirectory } from '@robota-sdk/agent-remote-pairing/local';

import { listPeers } from '../remote-control/local-peer-registry.js';
import { resolveRendezvousDirectory } from '../remote-control/local-peer-rendezvous.js';
import { createProductUserSessionStore } from '../product/session-stores.js';
import { productSecureMode } from '../product/session-sealing.js';
import {
  listSupervisedSessions,
  resolveSupervisedDirectory,
} from './supervised-session-control.js';
import { writeErrorText, writeText } from '../terminal-output/for-person.js';
import { writeForProgram } from '../terminal-output/for-program.js';

import type { IInteractiveSessionStore } from '@robota-sdk/agent-interface/session';

interface IPeer {
  readonly sessionId: string;
  readonly liveness: 'alive' | 'dead' | 'unknown';
  readonly status: 'working' | 'needs-input' | 'idle' | 'unknown';
}

export interface ISessionListDependencies {
  readonly cliName: string;
  /**
   * `undefined` in secure mode, where this command opens no saved conversation: a process that is no
   * conversation surface holds no key holder, so no store may be built for it, and it reports the
   * saved sessions as sealed instead of listing or counting them.
   */
  readonly userSessionStore: IInteractiveSessionStore | undefined;
  readonly projectSessionStore?: IInteractiveSessionStore;
  readonly readPeers: () =>
    | { readonly status: 'available'; readonly peers: readonly IPeer[] }
    | { readonly status: 'unavailable' };
}

interface IResult {
  readonly exitCode: number;
  /** What `stdout` is: text for a person, or JSON for the program that asked for it. */
  readonly format: 'text' | 'json';
  readonly stdout: string;
  readonly stderr: string;
}

const HELP = (cliName: string): string => `Usage: ${cliName} session list [--format text|json]\n`;

/** What the saved-sessions group says in secure mode, where this command opens none. */
const SEALED_SAVED_SESSIONS =
  'Saved sessions are sealed in secure mode and are not listed here; run /unlock in the terminal, then /resume.';

/** Inspect, but never create or change, the guarded same-user peer rendezvous. */
export function readLocalPeersForInventory(
  directory: string,
): ReturnType<ISessionListDependencies['readPeers']> {
  try {
    if (lstatSync(directory).isSymbolicLink()) return { status: 'unavailable' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'available', peers: [] };
    }
    return { status: 'unavailable' };
  }
  const admission = admitLocalPeerDirectory(directory, { expectedUid: process.getuid?.() ?? 0 });
  if (!admission.admitted || !admission.binding) return { status: 'unavailable' };
  try {
    return {
      status: 'available',
      peers: listPeers({ guardedDirectory: admission.binding.guardedDirectory }).map((peer) => ({
        sessionId: peer.entry.sessionId,
        liveness: peer.liveness,
        status: peer.status,
      })),
    };
  } catch {
    return { status: 'unavailable' };
  }
}

export function executeSessionListCommand(
  argv: readonly string[],
  dependencies: ISessionListDependencies,
): IResult {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    return { exitCode: 0, format: 'text', stdout: HELP(dependencies.cliName), stderr: '' };
  }
  const format =
    argv.length === 0 ? 'text' : argv.length === 2 && argv[0] === '--format' ? argv[1] : undefined;
  if (format !== 'text' && format !== 'json') {
    return { exitCode: 1, format: 'text', stdout: '', stderr: HELP(dependencies.cliName) };
  }

  try {
    const peerSnapshot = dependencies.readPeers();
    const live = {
      status: peerSnapshot.status,
      processes:
        peerSnapshot.status === 'available'
          ? peerSnapshot.peers
              .filter((peer) => peer.liveness !== 'dead')
              .map((peer) => ({
                id: peer.sessionId,
                liveness: peer.liveness,
                activity: peer.liveness === 'alive' ? peer.status : 'unknown',
              }))
              .sort((a, b) => a.id.localeCompare(b.id))
          : [],
    };
    const savedById = new Map<
      string,
      {
        id: string;
        availability: string;
        source: 'user' | 'project';
        authorship?: 'verified' | 'unverified';
      }
    >();
    // Sealed sessions whose keys are locked are not listed (there is nothing to show of them), so
    // they are counted from the same scan: without it a person with only sealed sessions would read
    // "(none)".
    let locked = 0;
    let noKeys = 0;
    const sealed = dependencies.userSessionStore === undefined;
    // Sealed: nothing is opened, whatever else a caller handed over.
    for (const [source, store] of sealed
      ? []
      : ([
          ['user', dependencies.userSessionStore],
          ['project', dependencies.projectSessionStore],
        ] as const)) {
      const scan = scanSessionStore(store);
      locked += scan.locked;
      noKeys += scan.noKeys ?? 0;
      for (const entry of scan.entries) {
        if (entry.outcome.status === 'missing') continue;
        // A store that seals says whose each record is; a plain one says nothing of it.
        const authorship = entry.outcome.status === 'valid' ? entry.outcome.authorship : undefined;
        savedById.set(entry.id, {
          id: entry.id,
          availability: entry.outcome.status,
          source,
          ...(authorship !== undefined ? { authorship } : {}),
        });
      }
    }
    // Records nobody vouched for come after every other, never ranked among them.
    const unverifiedLast = (session: { readonly authorship?: string }): number =>
      session.authorship === 'unverified' ? 1 : 0;
    const saved = [...savedById.values()].sort(
      (a, b) => unverifiedLast(a) - unverifiedLast(b) || a.id.localeCompare(b.id),
    );
    const lockedNotice = lockedSessionsNotice(locked, noKeys);
    const stdout =
      format === 'json'
        ? `${JSON.stringify({ live, saved, ...(sealed ? { savedSealed: true } : {}), ...(locked > 0 ? { locked } : {}), ...(noKeys > 0 ? { noKeys } : {}) })}\n`
        : [
            'Live processes (not linked to saved sessions):',
            live.status === 'unavailable'
              ? '  (unavailable)'
              : live.processes.length === 0
                ? '  (none)'
                : live.processes
                    .map(
                      (peer) =>
                        `  ${JSON.stringify(peer.id)}  liveness ${peer.liveness}  activity ${peer.activity}`,
                    )
                    .join('\n'),
            'Saved sessions (not linked to live processes):',
            sealed
              ? `  ${SEALED_SAVED_SESSIONS}`
              : saved.length === 0
                ? '  (none)'
                : saved
                    .map(
                      (session) =>
                        `  ${JSON.stringify(session.id)}  ${session.availability}  ${session.source}` +
                        (session.authorship === 'unverified' ? '  unverified' : ''),
                    )
                    .join('\n'),
            ...(lockedNotice !== undefined ? [`  ${lockedNotice}`] : []),
          ].join('\n') + '\n';
    return {
      exitCode: live.status === 'unavailable' ? 1 : 0,
      format,
      stdout,
      stderr:
        live.status === 'unavailable'
          ? 'Local peer discovery is unavailable; saved session listing is shown separately.\n'
          : '',
    };
  } catch {
    return {
      exitCode: 1,
      format: 'text',
      stdout: '',
      stderr: 'Unable to enumerate local sessions.\n',
    };
  }
}

/**
 * Runs `session list`. In secure mode this process holds no key holder (it is no conversation
 * surface), so it builds no session store and the saved sessions are reported as sealed; the live
 * processes and supervised sessions come from registrations, which hold no conversation.
 * `projectSessionStore` is asked for only where saved sessions are read.
 */
export async function runSessionListCommand(
  argv: readonly string[],
  productRuntime: ICliRuntimeContext,
  projectSessionStore?: () => IInteractiveSessionStore | undefined,
): Promise<number> {
  const sealed = productSecureMode(productRuntime);
  const project = sealed ? undefined : projectSessionStore?.();
  const result = executeSessionListCommand(argv, {
    cliName: productRuntime.vocabulary.cliName,
    userSessionStore: sealed ? undefined : createProductUserSessionStore(productRuntime),
    ...(project ? { projectSessionStore: project } : {}),
    readPeers: () => readLocalPeersForInventory(resolveRendezvousDirectory(productRuntime)),
  });
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    writeText(result.stdout);
    return result.exitCode;
  }
  if (!result.stdout) {
    if (result.stderr) writeErrorText(result.stderr);
    return result.exitCode;
  }
  let supervised: {
    status: 'available' | 'unavailable';
    sessions: Awaited<ReturnType<typeof listSupervisedSessions>>;
  };
  try {
    supervised = {
      status: 'available',
      sessions: await listSupervisedSessions(
        resolveSupervisedDirectory(productRuntime),
        undefined,
        { includeExternalEvents: true },
      ),
    };
  } catch {
    supervised = { status: 'unavailable', sessions: [] };
  }
  if (result.format === 'json') {
    const base = JSON.parse(result.stdout) as Record<string, unknown>;
    writeForProgram('json-result', `${JSON.stringify({ ...base, supervised })}\n`);
  } else {
    const rows =
      supervised.status === 'unavailable'
        ? '  (unavailable)'
        : supervised.sessions.length === 0
          ? '  (none)'
          : supervised.sessions
              .map(
                (row) =>
                  `  ${row.id}  liveness ${row.liveness}  control ${row.control}  activity ${row.activity}${row.problem ? `  ${row.problem}` : ''}`,
              )
              .join('\n');
    writeText(
      `${result.stdout}Supervised sessions (owned, not linked to peers or saved records):\n${rows}\n`,
    );
  }
  if (result.stderr) writeErrorText(result.stderr);
  if (supervised.status === 'unavailable') {
    writeErrorText('Supervised session discovery is unavailable.\n');
  }
  return result.exitCode || (supervised.status === 'unavailable' ? 1 : 0);
}
