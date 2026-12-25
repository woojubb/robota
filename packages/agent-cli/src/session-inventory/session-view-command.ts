import type { ICliRuntimeContext } from '../product/runtime-context.js';
import { statSync } from 'node:fs';
import type { IOwnerHandover } from '@robota-sdk/agent-keyring';

import { productSecureMode } from '../product/session-sealing.js';
import { canonicalDirectory, createKeyringFileStore, stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { openOwnerAtTerminal } from '../secure/owner-at-terminal.js';
import { openSecureTerminal } from '../secure/secure-terminal.js';
import { openInBrowser, type TStartOpener } from '../startup/browser-opener.js';
import { resolveScreenReaderRenderFields } from '../startup/screen-reader-enablement.js';
import { readUserSettingsOrExit } from '../startup/user-settings.js';
import {
  getVerifiedSupervisedPr,
  isSupervisedSessionName,
  parseSupervisedPr,
  listSupervisedSessions,
  resolveSupervisedDirectory,
} from './supervised-session-control.js';

import {
  runConfirmedAttach,
  supervisedSessionAttachMessages,
  type TAttachedAppRender,
} from './session-attach-command.js';
import { openSecureAttach } from './secure-attach-client.js';
import { ensureWorkspaceRootBroker } from '../startup/workspace-root-broker-composition.js';
import { secureOwnerControl } from './secure-owner-control.js';

import type { TSettingsData } from '@robota-sdk/agent-framework';
import type {
  ISupervisedStartTrustQuestion,
  renderSupervisedSessionView,
  TSupervisedStartTrustChoice,
  TSupervisedViewExit,
} from '@robota-sdk/agent-ui-terminal';

const VIEW_STATES = ['needs-input', 'working', 'idle', 'unknown', 'unverified', 'dead'] as const;
type TViewState = (typeof VIEW_STATES)[number];
const HELP = (cliName: string): string =>
  `Usage: ${cliName} session view [--cwd <directory>] [--name <text>] [--pr <number>] [--state <state>] [--screen-reader|--no-screen-reader]\n` +
  `States: ${VIEW_STATES.join(', ')}\n`;

function isViewState(value: string | undefined): value is TViewState {
  return VIEW_STATES.some((state) => state === value);
}

/**
 * How the session view opens a pull request's page: the product's own browser opener, which runs the
 * platform's opener by argv (in its own session in secure mode) and opens only an https link.
 */
export function createProductSessionPrOpener(
  deps: { readonly platform?: NodeJS.Platform; readonly start?: TStartOpener } = {},
): (url: string) => Promise<void> {
  return async (url) => openInBrowser(new URL(url), deps);
}

export interface ISessionViewCommandOptions {
  readonly productRuntime: ICliRuntimeContext;
  readonly isTTY?: boolean;
  readonly settings?: TSettingsData;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly root?: string;
  /**
   * Supplied by the interactive CLI; the headless runtime has no terminal UI to render with. It
   * resolves how the view ended; an attach the user confirmed there is run, then the view returns.
   */
  readonly render?: (
    options: Parameters<typeof renderSupervisedSessionView>[0],
  ) => Promise<TSupervisedViewExit | void>;
  /** Renders the terminal UI on an attached session; without it the view lists, but refuses to attach. */
  readonly renderAttached?: TAttachedAppRender;
  readonly stop?: typeof stopSupervisedSession;
  /** Starts a background session; `choice` is the person's answer for a folder not trusted yet. */
  readonly start?: (cwd: string, choice?: TSupervisedStartTrustChoice) => Promise<string>;
  /** The question to ask first when `cwd` is not trusted yet; none when it needs no answer. */
  readonly startTrustQuestion?: (cwd: string) => Promise<ISupervisedStartTrustQuestion | undefined>;
  readonly launchCwd?: string;
  readonly openUrl?: (url: string) => Promise<unknown>;
  readonly openSecureOwner?: () => Promise<IOwnerHandover | undefined>;
  /** Ends the waits for a runtime in place of each step's default; opening a link keeps the link's own limit. */
  readonly deadline?: AbortSignal;
}

/** Run the global supervised view without constructing a foreground interactive session. */
export async function runSessionViewCommand(
  argv: readonly string[],
  options: ISessionViewCommandOptions,
): Promise<number> {
  const cliName = options.productRuntime.vocabulary.cliName;
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    process.stdout.write(HELP(cliName));
    return 0;
  }
  let flag: boolean | undefined;
  let cwdArg: string | undefined;
  let nameFilter: string | undefined;
  let prFilter: number | undefined;
  let stateFilter: TViewState | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--screen-reader' || arg === '--no-screen-reader') {
      if (flag !== undefined) {
        process.stderr.write(HELP(cliName));
        return 1;
      }
      flag = arg === '--screen-reader';
    } else if (
      arg === '--cwd' &&
      cwdArg === undefined &&
      argv[index + 1] &&
      !argv[index + 1]!.startsWith('--')
    ) {
      cwdArg = argv[++index];
    } else if (
      arg === '--name' &&
      nameFilter === undefined &&
      isSupervisedSessionName(argv[index + 1])
    ) {
      nameFilter = argv[++index];
    } else if (
      arg === '--pr' &&
      prFilter === undefined &&
      /^[1-9][0-9]*$/u.test(argv[index + 1] ?? '') &&
      Number.isSafeInteger(Number(argv[index + 1]))
    ) {
      prFilter = Number(argv[++index]);
    } else if (arg === '--state' && stateFilter === undefined && isViewState(argv[index + 1])) {
      stateFilter = argv[++index] as TViewState;
    } else {
      process.stderr.write(HELP(cliName));
      return 1;
    }
  }
  if (!(options.isTTY ?? (process.stdin.isTTY === true && process.stdout.isTTY === true))) {
    process.stderr.write(
      `Session view requires an interactive TTY; use ${cliName} session list for finite text or JSON output.\n`,
    );
    return 1;
  }
  const screenReader = resolveScreenReaderRenderFields(
    options.settings ?? readUserSettingsOrExit(options.productRuntime),
    flag,
    options.env ?? options.productRuntime.environment,
  );
  let cwd: string | undefined;
  if (cwdArg !== undefined) {
    try {
      cwd = canonicalDirectory(cwdArg);
      if (!statSync(cwd).isDirectory()) throw new Error('Not a directory.');
    } catch {
      process.stderr.write('Unable to select a working directory for the session view.\n');
      return 1;
    }
  }
  if (!options.render) {
    process.stderr.write(
      `${cliName} session view needs the interactive CLI; this runtime has no terminal UI.\n`,
    );
    return 1;
  }
  try {
    const root = options.root ?? resolveSupervisedDirectory(options.productRuntime);
    const { start, deadline } = options;
    const startTrustQuestion = options.startTrustQuestion;
    const startCwd = cwd ?? options.launchCwd ?? process.cwd();
    const render = options.render;
    // After the first render this process has printed its screen-reader line, and a view that
    // comes back from an attach reopens on the row and grouping it was left with.
    let reopen: { readonly id: string; readonly groupByDirectory: boolean } | undefined;
    const view = (): ReturnType<typeof render> => render({
      ...(reopen === undefined
        ? {}
        : { announce: false, initialSelectedId: reopen.id, initialGroupByDirectory: reopen.groupByDirectory }),
      loadRows: (signal) =>
        listSupervisedSessions(root, signal, {
          cwd,
          name: nameFilter,
          pr: prFilter,
          includeName: true,
          includeCwd: true,
          includePr: true,
          includeGeneration: true,
          deadline,
        }),
      ...(productSecureMode(options.productRuntime) ? { attachWithoutConfirmation: true } : {}),
      ...(productSecureMode(options.productRuntime) && start !== undefined ? { deferStart: true } : {}),
      ...(productSecureMode(options.productRuntime) ? { deferPr: true } : {}),
      onStop: (id, generation) => (options.stop ?? stopSupervisedSession)(id, root, generation, { deadline }),
      onOpenPr: async (id, url, generation) => {
        const verified = await getVerifiedSupervisedPr(id, root, generation, { deadline });
        if (verified?.url !== url)
          throw new Error('Supervised session PR link changed or is stale.');
        await (options.openUrl ?? createProductSessionPrOpener())(url);
      },
      ...(start === undefined ? {} : { onStart: (choice) => start(startCwd, choice) }),
      ...(startTrustQuestion === undefined
        ? {}
        : { startTrustQuestion: () => startTrustQuestion(startCwd) }),
      trustStatusCommand: `${cliName} trust status`,
      filteredByCwd: cwd !== undefined,
      filteredByName: nameFilter !== undefined,
      filteredByPr: prFilter !== undefined,
      stateFilter,
      screenReader: screenReader.screenReader,
      screenReaderChannel: screenReader.screenReaderChannel,
      screenReaderHint: screenReader.screenReaderHint,
    });
    for (;;) {
      const ended = await view();
      if (ended?.kind === 'open-pr') {
        try {
          const status = await secureOwnerControl({ productRuntime: options.productRuntime, root, id: ended.id,
            generation: ended.generation, command: 'status', fields: {}, deadline,
            ...(options.openSecureOwner === undefined ? {} : { openOwner: options.openSecureOwner }) });
          const pr = typeof status.pr === 'object' && status.pr !== null && !Array.isArray(status.pr) && 'url' in status.pr
            ? parseSupervisedPr(status.pr.url) : undefined;
          if (status.status !== 'running' || pr === undefined) throw new Error('The secure runtime has no verified PR link.');
          await (options.openUrl ?? createProductSessionPrOpener())(pr.url);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : 'Unable to open the secure session PR.'}\n`);
        }
        continue;
      }
      if (ended?.kind === 'start') {
        if (start !== undefined) {
          try { await start(startCwd, ended.choice); }
          catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'Unable to start a secure session.'}\n`); }
        }
        continue;
      }
      if (ended === undefined || ended.kind !== 'attach') return 0;
      reopen = { id: ended.id, groupByDirectory: ended.groupByDirectory };
      const renderAttached = options.renderAttached;
      if (renderAttached === undefined) {
        process.stderr.write('Attaching needs the interactive CLI; this runtime has no terminal UI.\n');
        continue;
      }
      // The yes was given in the view for this row's process start; the attach holds it to that start.
      const rows = await listSupervisedSessions(root, undefined, { includeName: true, includeCwd: true, deadline }).catch(() => []);
      const { mode } = ended;
      const sessionLabel = rows.find((row) => row.id === ended.id)?.name ?? ended.id;
      if (productSecureMode(options.productRuntime)) {
        const product = options.productRuntime;
        let owner: IOwnerHandover | undefined;
        try {
          owner = await (options.openSecureOwner ?? (() => openOwnerAtTerminal({
            store: createKeyringFileStore({ path: product.layout.userPaths.keyring, root: product.layout.userRoot }),
            terminal: openSecureTerminal(), purpose: `attach to ${ended.id}`,
            report: (message) => process.stderr.write(`${message}\n`),
          })))();
          if (owner === undefined) {
            process.stderr.write('Attach cancelled: secure mode needs an unlock.\n');
            continue;
          }
          const handover = owner;
          await runConfirmedAttach({
            id: ended.id, mode, generation: ended.generation, root,
            open: async (id, selectedMode, selectedRoot, generation) => {
              if (generation === undefined) throw new Error('Secure attach needs a runtime generation.');
              const selectedWorkspace = rows.find((row) => row.id === id)?.cwd;
              if (!selectedWorkspace) throw new Error('The secure runtime workspace is unavailable.');
              return openSecureAttach({ id, mode: selectedMode, root: selectedRoot, generation, handover, deadline,
                workspace: selectedWorkspace, brokerEndpoint: await ensureWorkspaceRootBroker(product), brokerTimeoutMs: product.brokerTimeoutMs,
                onMismatch: () => process.stderr.write('Warning: the runtime keyring sealing key differs from the unlocked key. Run secure verify to investigate.\n') });
            },
            render: (open) => renderAttached({ ...open, mode, sessionLabel: ended.id, screenReaderFlag: flag, announce: false }),
            messages: supervisedSessionAttachMessages(ended.id, cliName),
          });
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : 'Unable to attach.'}\n`);
        } finally { owner?.dispose(); }
        continue;
      }
      await runConfirmedAttach({
        id: ended.id,
        mode,
        generation: ended.generation,
        root,
        deadline,
        // The view already printed this process's screen-reader line.
        render: (open) =>
          renderAttached({ ...open, mode, sessionLabel, screenReaderFlag: flag, announce: false }),
        messages: supervisedSessionAttachMessages(ended.id, cliName),
      });
    }
  } catch {
    process.stderr.write('Unable to render the supervised session view.\n');
    return 1;
  }
}
