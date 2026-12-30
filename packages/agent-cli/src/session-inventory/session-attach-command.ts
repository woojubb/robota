import type { ICliRuntimeContext } from '../product/runtime-context.js';
/**
 * `the CLI session attach <id> [--observe]`: put this terminal on a live supervised session.
 *
 * Attaching is a trust action: the terminal gets the session's conversation and, in drive mode, sends
 * prompts and answers its permission questions. So it runs only for a person at an interactive
 * terminal who confirms it there. A caller without a terminal — a script, or a model running shell
 * commands — is refused with the command a person should run instead.
 */

import { confirmAttachOnTerminal, type IAttachConfirmation } from './attach-confirmation.js';
import { productSecureMode } from '../product/session-sealing.js';
import { SUPERVISED_ID_PATTERN } from '@robota-sdk/agent-local-host';
import { writeErrorText, writeTerminalError, writeText } from '../terminal-output/for-person.js';
import { openSecureAttach } from './secure-attach-client.js';
import { ensureWorkspaceRootBroker } from '../startup/workspace-root-broker-composition.js';
import { openSupervisedAttach, type ISupervisedAttachConnection } from './supervised-attach-client.js';
import { listSupervisedSessions, resolveSupervisedDirectory } from './supervised-session-control.js';

import { openSessionOwner, type TOpenSessionOwner } from './session-owner.js';
import type { IOwnerHandover } from '@robota-sdk/agent-keyring';
import type { IRenderAttachedAppOptions, TAttachedSessionEnd } from '@robota-sdk/agent-ui-terminal';

/**
 * Written for whoever reads `--help`, a model included: what it does, when to use it, what it
 * returns, and that only the user can run it.
 */
export const SESSION_ATTACH_HELP = (cliName: string): string =>
  `Usage: ${cliName} session attach <supervised-id> [--observe] [--screen-reader|--no-screen-reader]\n` +
  '\n' +
  `Attach this terminal to a live supervised session started with \`${cliName} session start --background\`.\n` +
  'Drive mode (the default) sends prompts and answers the session\'s questions alongside its other\n' +
  'surfaces; --observe follows the conversation read-only. Use it to check on or steer a background\n' +
  `session; find ids with \`${cliName} session list\` or \`${cliName} session view\`.\n` +
  '\n' +
  'It needs an interactive terminal and asks for confirmation there; in secure mode the owner unlocks\n' +
  'with a passphrase instead, so only the user can run it; a script or an agent should suggest the command instead.\n' +
  'Detach with /exit, Ctrl-C or\n' +
  'Ctrl-]: the session keeps running. Exits 0 after detaching, 1 when it could not attach.\n';

/** An admitted attach: the protocol connection and the driver id the session assigned it. */
type TOpenAttach = Pick<IRenderAttachedAppOptions, 'connection' | 'driverId'>;

/** The CLI adds its own screen-reader override and always specifies a confirmed role. */
export interface IAttachedAppRenderOptions
  extends TOpenAttach, Pick<IRenderAttachedAppOptions, 'sessionLabel' | 'announce'> {
  readonly mode: NonNullable<IRenderAttachedAppOptions['mode']>;
  readonly screenReaderFlag: boolean | undefined;
}

/** Renders the attached terminal UI until it ends; resolves how it ended. */
export type TAttachedAppRender = (options: IAttachedAppRenderOptions) => Promise<TAttachedSessionEnd>;

export interface IConfirmedAttach {
  readonly id: string;
  readonly mode: 'drive' | 'observe';
  /** The process start the user confirmed; a restart since then is refused. */
  readonly generation: string;
  readonly root: string;
  /** Run the terminal's view on the open connection; resolves how it ended. */
  readonly render: (attach: TOpenAttach) => Promise<TAttachedSessionEnd>;
  /** Printed once the view ended: the user left, or the session closed the connection. */
  readonly messages: { readonly detached: string; readonly closed: string };
  readonly open?: typeof openSupervisedAttach;
  /** Ends the wait for the runtime's answer in place of the default two seconds. */
  readonly deadline?: AbortSignal;
}

/** Attach after the user said yes, run the view until it ends, and always detach. */
export async function runConfirmedAttach(attach: IConfirmedAttach): Promise<number> {
  let connection: ISupervisedAttachConnection;
  try {
    connection = await (attach.open ?? openSupervisedAttach)(attach.id, attach.mode, attach.root, attach.generation, { deadline: attach.deadline });
  } catch (error) {
    writeTerminalError(error, 'Unable to attach.');
    return 1;
  }
  let ended: TAttachedSessionEnd;
  let detachFailure: unknown;
  try {
    ended = await attach.render({
      connection: {
        send: connection.send,
        subscribe: connection.subscribe,
        onClose: connection.onClose,
        ...(connection.ownerSessions !== undefined ? { ownerSessions: connection.ownerSessions } : {}),
      },
      driverId: connection.driverId,
    });
  } finally {
    try { await connection.detach(); } catch (error) { detachFailure = error; }
  }
  if (detachFailure !== undefined) {
    writeTerminalError(detachFailure, 'Unable to confirm detach.');
    return 1;
  }
  writeText(`${ended === 'closed' ? attach.messages.closed : attach.messages.detached}\n`);
  return 0;
}

/** What to print when an attach to a supervised session ends. */
export function supervisedSessionAttachMessages(id: string, cliName: string): IConfirmedAttach['messages'] {
  return {
    closed: `Supervised session ${id} closed the connection (it stopped, or cut this terminal off).`,
    detached: `Detached from ${id}. It keeps running; stop it with ${cliName} session stop ${id} or from ${cliName} session view.`,
  };
}

export interface ISessionAttachCommandOptions {
  readonly productRuntime: ICliRuntimeContext;
  readonly isTTY?: boolean;
  readonly root?: string;
  /** Supplied by the interactive CLI; resolves how the terminal UI ended. */
  readonly render?: TAttachedAppRender;
  readonly confirm?: (question: IAttachConfirmation) => Promise<boolean>;
  readonly openSecureOwner?: TOpenSessionOwner;
  /** Ends each wait for a runtime, including the link handshake, in place of its default. */
  readonly deadline?: AbortSignal;
}

type TSecureTarget = Omit<IConfirmedAttach, 'open' | 'deadline'> & {
  readonly workspace: string | undefined;
};

/** All secure entry points keep the owner alive through detach, including failed attaches. */
export async function runSecureAttach(
  options: Pick<ISessionAttachCommandOptions, 'productRuntime' | 'openSecureOwner' | 'deadline'>,
  purpose: string,
  select: (owner: IOwnerHandover) => TSecureTarget | Promise<TSecureTarget>,
): Promise<number> {
  const { productRuntime: product, deadline } = options;
  let owner: IOwnerHandover | undefined;
  try {
    owner = await openSessionOwner(product, purpose, options.openSecureOwner);
    if (owner === undefined) {
      writeErrorText('Attach cancelled: secure mode needs an unlock.\n');
      return 1;
    }
    const handover = owner;
    const { workspace, ...target } = await select(handover);
    if (!workspace) throw new Error('The secure runtime workspace is unavailable.');
    return await runConfirmedAttach({
      ...target,
      deadline,
      open: async (id, mode, root, generation) => {
        if (generation === undefined) throw new Error('Secure attach needs a runtime generation.');
        return openSecureAttach({
          id, mode, root, generation, handover, deadline, workspace,
          brokerEndpoint: await ensureWorkspaceRootBroker(product),
          brokerTimeoutMs: product.brokerTimeoutMs,
          onMismatch: () => writeErrorText(
            'Warning: the runtime keyring sealing key differs from the unlocked key. Run secure verify to investigate.\n',
          ),
        });
      },
    });
  } catch (error) {
    writeTerminalError(error, 'Unable to attach.');
    return 1;
  } finally {
    owner?.dispose();
  }
}

export async function runSessionAttachCommand(
  argv: readonly string[],
  options: ISessionAttachCommandOptions,
): Promise<number> {
  const cliName = options.productRuntime.vocabulary.cliName;
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    writeText(SESSION_ATTACH_HELP(cliName));
    return 0;
  }
  const [id, ...flags] = argv;
  const observe = flags.includes('--observe');
  const screenReaderFlags = flags.filter((flag) => flag === '--screen-reader' || flag === '--no-screen-reader');
  if (
    id === undefined || !SUPERVISED_ID_PATTERN.test(id) || new Set(flags).size !== flags.length ||
    screenReaderFlags.length > 1 ||
    flags.some((flag) => flag !== '--observe' && flag !== '--screen-reader' && flag !== '--no-screen-reader')
  ) {
    writeErrorText(SESSION_ATTACH_HELP(cliName));
    return 1;
  }
  const mode = observe ? 'observe' : 'drive';
  const { deadline } = options;
  const command = `${cliName} session attach ${id}${observe ? ' --observe' : ''}`;
  if (!(options.isTTY ?? (process.stdin.isTTY === true && process.stdout.isTTY === true))) {
    writeErrorText(
      'Attaching needs an interactive terminal and the user\'s confirmation. ' +
        `Ask the user to run: ${command}\n`,
    );
    return 1;
  }
  const render = options.render;
  if (render === undefined) {
    writeErrorText(`${cliName} session attach needs the interactive CLI; this runtime has no terminal UI.\n`);
    return 1;
  }
  const screenReaderFlag = screenReaderFlags.length === 0 ? undefined : screenReaderFlags[0] === '--screen-reader';
  const root = options.root ?? resolveSupervisedDirectory(options.productRuntime);
  let row;
  try {
    row = (await listSupervisedSessions(root, undefined, { includeName: true, includeCwd: true, includeGeneration: true, deadline }))
      .find((candidate) => candidate.id === id);
  } catch {
    row = undefined;
  }
  if (row?.liveness !== 'alive' || row.control !== 'available' || row.generation === undefined) {
    writeErrorText(`${id} is not a live supervised session this terminal can attach to.\n`);
    return 1;
  }
  if (productSecureMode(options.productRuntime)) {
    const { generation, cwd } = row;
    return runSecureAttach(options, `attach to ${id}`, () => ({
      id, mode, generation, root, workspace: cwd,
      render: (open) => render({ ...open, mode, sessionLabel: id, screenReaderFlag }),
      messages: supervisedSessionAttachMessages(id, cliName),
    }));
  }
  const question: IAttachConfirmation = { id, ...(row.name !== undefined ? { name: row.name } : {}), mode };
  if (!(await (options.confirm ?? confirmAttachOnTerminal)(question))) {
    writeErrorText('Attach cancelled.\n');
    return 1;
  }
  // Bound to the generation the user confirmed: a restart in the meantime is a different session.
  const sessionLabel = row.name ?? id;
  return runConfirmedAttach({
    id, mode, generation: row.generation, root, deadline,
    render: (open) => render({ ...open, mode, sessionLabel, screenReaderFlag }),
    messages: supervisedSessionAttachMessages(id, cliName),
  });
}
