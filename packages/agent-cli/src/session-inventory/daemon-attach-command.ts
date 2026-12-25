import type { ICliRuntimeContext } from '../product/runtime-context.js';
/**
 * `the CLI --attach`: the full terminal UI on this workspace's daemon, instead of a session of its own.
 *
 * The daemon's session is the daemon's: its model, permissions and conversation come from how it
 * started, so this terminal takes presentation flags only. Attaching is the same trust action as
 * `the CLI session attach` — an interactive terminal and the user's yes on it — and detaching leaves
 * the daemon running.
 */

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';

import { productSecureMode } from '../product/session-sealing.js';
import { canonicalDirectory, createKeyringFileStore, proveWorkspaceDaemon } from '@robota-sdk/agent-local-host';
import { openOwnerAtTerminal } from '../secure/owner-at-terminal.js';
import { openSecureTerminal } from '../secure/secure-terminal.js';
import { confirmAttachOnTerminal, type IAttachConfirmation } from './attach-confirmation.js';
import { findWorkspaceDaemon } from './daemon-command.js';
import { runConfirmedAttach, type TAttachedAppRender } from './session-attach-command.js';
import { openSecureAttach } from './secure-attach-client.js';
import { ensureWorkspaceRootBroker } from '../startup/workspace-root-broker-composition.js';
import { listSupervisedSessions, resolveSupervisedDirectory } from './supervised-session-control.js';

import type { openSupervisedAttach } from './supervised-attach-client.js';

export const DAEMON_ATTACH_FLAG = '--attach';

/**
 * Written for whoever reads `--help`, a model included: what it does, when to use it, what it
 * returns, and that only the user can run it.
 */
export const DAEMON_ATTACH_HELP = (cliName: string): string =>
  `Usage: ${cliName} --attach [--screen-reader|--no-screen-reader]\n` +
  '\n' +
  `Open the full terminal UI on this workspace's running daemon (${cliName} daemon start) instead of\n` +
  'starting a session of its own: the same conversation, prompts and questions its other clients\n' +
  "see, and its sessions to list, start and switch. The daemon's session is shaped by the daemon, so\n" +
  'no option that shapes a session is taken; to change one, restart the daemon.\n' +
  '\n' +
  'It needs an interactive terminal and asks for confirmation there; in secure mode the owner unlocks\n' +
  'with a passphrase instead, so only the user can run it; a script or an agent should suggest the command instead.\n' +
  `In plain mode a client may instead use the URL from \`${cliName} daemon start --json\`. Detach with /exit\n` +
  'or Ctrl-C: the daemon keeps running. Exits 0\n' +
  'after detaching, 1 when it could not attach.\n';

export interface IDaemonAttachCommandOptions {
  readonly productRuntime: ICliRuntimeContext;
  /** The directory the command runs in; its real path names the workspace. */
  readonly cwd: string;
  readonly isTTY?: boolean;
  readonly root?: string;
  readonly list?: typeof listSupervisedSessions;
  /** Supplied by the interactive CLI; absent in a runtime without a terminal UI. */
  readonly render?: TAttachedAppRender;
  readonly confirm?: (question: IAttachConfirmation) => Promise<boolean>;
  readonly open?: typeof openSupervisedAttach;
  readonly openSecureOwner?: () => Promise<IOwnerHandover | undefined>;
  /** Ends the waits for a runtime in place of each step's default; opening a link keeps the link's own limit. */
  readonly deadline?: AbortSignal;
}

/** `the CLI --attach …`: the flag given to the CLI itself, not to a subcommand. */
export function isDaemonAttachInvocation(args: readonly string[]): boolean {
  return args.includes(DAEMON_ATTACH_FLAG) && args[0]?.startsWith('-') === true;
}

type TParsed =
  | { readonly kind: 'help' }
  | { readonly kind: 'usage' }
  | { readonly kind: 'refused'; readonly argument: string }
  | { readonly kind: 'attach'; readonly screenReader: boolean | undefined };

function parseAttachArgs(args: readonly string[]): TParsed {
  if (args.includes('--help') || args.includes('-h')) return { kind: 'help' };
  let attach = 0;
  let screenReader: boolean | undefined;
  for (const argument of args) {
    if (argument === DAEMON_ATTACH_FLAG) {
      attach += 1;
    } else if (argument === '--screen-reader' || argument === '--no-screen-reader') {
      if (screenReader !== undefined) return { kind: 'usage' };
      screenReader = argument === '--screen-reader';
    } else {
      return { kind: 'refused', argument };
    }
  }
  return attach === 1 ? { kind: 'attach', screenReader } : { kind: 'usage' };
}

export async function runDaemonAttachCommand(
  args: readonly string[],
  options: IDaemonAttachCommandOptions,
): Promise<number> {
  const cliName = options.productRuntime.vocabulary.cliName;
  const parsed = parseAttachArgs(args);
  if (parsed.kind === 'help') {
    process.stdout.write(DAEMON_ATTACH_HELP(cliName));
    return 0;
  }
  if (parsed.kind === 'usage') {
    process.stderr.write(DAEMON_ATTACH_HELP(cliName));
    return 1;
  }
  if (parsed.kind === 'refused') {
    process.stderr.write(
      `${cliName} --attach does not take ${parsed.argument}: the daemon's session is shaped by the ` +
        'daemon, not by the terminal attaching to it. To run it differently, stop it with ' +
        `${cliName} daemon stop, change its settings, and start it again with ${cliName} daemon start.\n`,
    );
    return 1;
  }
  const render = options.render;
  if (render === undefined) {
    process.stderr.write(`${cliName} --attach needs the interactive CLI; this runtime has no terminal UI.\n`);
    return 1;
  }
  const root = options.root ?? resolveSupervisedDirectory(options.productRuntime);
  const { deadline } = options;
  let workspace: string;
  let daemon: Awaited<ReturnType<typeof findWorkspaceDaemon>>;
  try {
    workspace = canonicalDirectory(options.cwd);
    daemon = productSecureMode(options.productRuntime) ? undefined : await findWorkspaceDaemon(workspace, {
      root, deadline, ...(options.list !== undefined ? { list: options.list } : {}),
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Unable to find the daemon.'}\n`);
    return 1;
  }
  // Before the terminal check: a script learns the step it can take itself.
  if (daemon === undefined && !productSecureMode(options.productRuntime)) {
    process.stderr.write(`No daemon is running in ${workspace}. Start one with: ${cliName} daemon start\n`);
    return 1;
  }
  if (!(options.isTTY ?? (process.stdin.isTTY === true && process.stdout.isTTY === true))) {
    process.stderr.write(
      "Attaching needs an interactive terminal and the user's confirmation. " +
        `Ask the user to run: ${cliName} ${DAEMON_ATTACH_FLAG}\n`,
    );
    return 1;
  }
  if (productSecureMode(options.productRuntime)) {
    const product = options.productRuntime;
    let owner: IOwnerHandover | undefined;
    try {
      owner = await (options.openSecureOwner ?? (() => openOwnerAtTerminal({
        store: createKeyringFileStore({ path: product.layout.userPaths.keyring, root: product.layout.userRoot }),
        terminal: openSecureTerminal(), purpose: 'attach to the secure daemon',
        report: (message) => process.stderr.write(`${message}\n`),
      })))();
      if (owner === undefined) {
        process.stderr.write('Attach cancelled: secure mode needs an unlock.\n');
        return 1;
      }
      const handover = owner;
      const rows = await (options.list ?? listSupervisedSessions)(root, undefined, {
        includeGeneration: true, deadline,
      });
      const selected = await proveWorkspaceDaemon({ root, workspace, candidates: rows, handover, deadline });
      if (selected === undefined) throw new Error('No reported daemon could be proved by this owner.');
      const { id, generation } = selected;
      return await runConfirmedAttach({
        id, mode: 'drive', generation, root,
        open: async (selectedId, mode, selectedRoot, selectedGeneration) => {
          if (selectedGeneration === undefined) throw new Error('Secure attach needs a runtime generation.');
          return openSecureAttach({ id: selectedId, mode, root: selectedRoot, generation: selectedGeneration, handover, deadline,
            workspace, brokerEndpoint: await ensureWorkspaceRootBroker(product), brokerTimeoutMs: product.brokerTimeoutMs,
            onMismatch: () => process.stderr.write('Warning: the runtime keyring sealing key differs from the unlocked key. Run secure verify to investigate.\n') });
        },
        render: (open) => render({ ...open, mode: 'drive', sessionLabel: id, screenReaderFlag: parsed.screenReader }),
        messages: { detached: `Detached from daemon ${id}. It keeps running; stop it with ${cliName} daemon stop.`,
          closed: 'The daemon closed the connection (it stopped, or cut this terminal off).' },
      });
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'Unable to attach.'}\n`);
      return 1;
    } finally { owner?.dispose(); }
  }
  if (daemon === undefined) throw new Error('No daemon is available.');
  const { id, name, generation } = daemon;
  const question: IAttachConfirmation = { id, ...(name !== undefined ? { name } : {}), mode: 'drive' };
  if (!(await (options.confirm ?? confirmAttachOnTerminal)(question))) {
    process.stderr.write('Attach cancelled.\n');
    return 1;
  }
  // Bound to the process start the user confirmed: a daemon restarted since is a different one.
  return runConfirmedAttach({
    id,
    mode: 'drive',
    generation,
    root,
    deadline,
    render: (open) =>
      render({ ...open, mode: 'drive', sessionLabel: name ?? id, screenReaderFlag: parsed.screenReader }),
    messages: {
      detached: `Detached from daemon ${id}. It keeps running; stop it with ${cliName} daemon stop.`,
      closed: 'The daemon closed the connection (it stopped, or cut this terminal off).',
    },
    ...(options.open !== undefined ? { open: options.open } : {}),
  });
}
