/**
 * `the product secure enable | migrate [--dry-run] | compact`: seal the legacy
 * conversation stores, activate their dedicated archive, and compact the prompt history.
 *
 * Migrate and compact run only once secure mode is on; enable runs from plain or preparing mode.
 * All run at a terminal, as a person's own commands: none is a slash
 * command or a skill a model could run, neither is reachable through a transport, and a program the
 * model starts through its shell has no terminal to unlock at. Both unlock first: sealing needs only
 * the public key, but before an unlock that key is whatever the same-user-writable keyring file
 * holds, and migrating everything to a swapped key would hand everything over. A swapped key the unlock
 * finds is warned about before anything else, with `secure verify`'s exit statuses.
 *
 * `migrate` writes its marker before it looks for other product processes (`process-presence.ts`) and
 * refuses while one is alive, and at any other migration or compaction marker it cannot show gone; a
 * process whose state cannot be checked is listed, and continuing past it takes typing `proceed` —
 * after which nothing that process may be using is deleted. The plan and the caveat go to stdout,
 * since the secret terminal is wiped when it closes and what the person reads there would be gone;
 * nothing is written before the person answers on the terminal. `--dry-run` unlocks, prints the plan
 * and stops, writing nothing — the one write it can cause is the unlock's own repair of a swapped
 * sealing key, which it says. The steps run in order, each re-checking presence before it starts and
 * before it commits: a process that appears meanwhile stops the run, which is then incomplete and
 * safe to start again. The keys are locked again however the command ends, and a failure anywhere
 * after the unlock still ends with the status a repaired key calls for.
 *
 * A question nobody answers ends the command where it stands, with a line that says what was done and
 * what was not. That holds at the last question too, whether the migrated sessions are the person's:
 * the migration is done by then, and `enable` stops before it turns secure conversations on. The next
 * `enable` goes on from there; it seals nothing again, so it has no sessions to ask about, and each
 * stays unverified until its first resume asks.
 *
 * `compact` is the history compaction alone, under a marker of its own: two compactions would each
 * rename over the other's file, so it refuses while another migration or compaction runs, and a
 * migration refuses while it runs. A process building a store meanwhile goes on: terminals append to
 * the history by path, the compaction catches up what they wrote meanwhile, and the history is a
 * derived copy of what the session records hold.
 *
 * Whatever a step must leave as it is while it still holds plaintext — a link, a file with another
 * name, the history among them — makes the run incomplete, and the summary says what to do first.
 */

import { fingerprint } from '@robota-sdk/agent-keyring';

import {
  listProductPresence,
  writeProductMigrationMarker,
  type IPresenceEntry,
  type IProductMigrationMarker,
  type TProductMigrationMode,
} from '../product/process-presence.js';
import {
  compactProductPromptHistory,
  inspectProductPromptHistory,
} from '../product/session-stores.js';
import { userPaths } from '../product/user-paths.js';
import {
  QuestionNotAnsweredError,
  askOnTerminal,
  nameForTerminal,
} from '../terminal-output/for-person.js';
import { importSealedProjectArchives, importSealedUserArchive } from './secure-archive-import.js';
import {
  KeyHolder,
  SealingKeyMismatchError,
  readProductConversationMode,
  writeProductConversationMode,
} from '@robota-sdk/agent-local-host';
import {
  EXIT_FAILED,
  EXIT_OK,
  EXIT_SEALING_KEY_MISMATCH_INCOMPLETE,
  EXIT_SEALING_KEY_REPAIRED,
  describeMismatchFailure,
  fingerprintOf,
  mismatchOf,
  missingKeyring,
  warnSealingKeyMismatch,
  type ISecureOutput,
} from './sealing-key-warning.js';
import {
  createStoreMigrationSteps,
  reportLegacyManagedJournals,
  type IStoreMigrationStepOptions,
} from './migration-steps.js';
import { unlockAtTerminal } from './secure-conversations.js';

import type { ISecretTerminalSession } from '../devices/secret-terminal.js';
import type { IKeyringStore } from '@robota-sdk/agent-local-host';
import type {
  IMigratedSessions,
  IUnmarkedSessions,
  IMigrationContext,
  IMigrationStep,
  IMigrationStepOutcome,
  IMigrationStepReport,
} from './migration-step.js';
import type {
  TPromptHistoryCompaction,
  TPromptHistoryInspection,
  TPromptHistoryRefusal,
} from '@robota-sdk/agent-session/node';

export type {
  IMigrationContext,
  IMigrationStep,
  IMigrationStepOutcome,
  IMigrationStepReport,
} from './migration-step.js';

/** Something changed underneath, or a step stopped early: what is done is done, and a rerun finishes. */
export const EXIT_INCOMPLETE = 5;

/**
 * What the plan and the summary say about what migrating cannot do, one sentence per line. The
 * product's name is not in it: the same words hold for every product built on this.
 */
export const MIGRATION_CAVEAT: readonly string[] = Object.freeze([
  'Removing plaintext does not erase copies in filesystem snapshots (Time Machine, APFS/btrfs/ZFS snapshots), backups, cloud or dotfile sync, git history, copies already exported (OpenTelemetry content logs, hooks), or blocks an SSD/flash device keeps after deletion.',
  'File names, sizes, times and session ids stay visible; migrated payload files keep content-derived names.',
  'Processes the migration cannot see (older builds still running) may write plaintext again; quit every product window first.',
  'Not touched: curated project memory (`MEMORY.md`, `topics/`, shared through the repository by design), untrusted or non-Linux project roots (listed), peer files, sandbox quarantine, desktop browser drafts, SDK spill directories (listed), other or relocated state roots, earlier copies of the keyring.',
]);

/**
 * Said on macOS, where every flush the migration makes reaches only the drive's own cache: Node offers
 * no `F_FULLFSYNC`, so the order it writes in is all that protects what it rewrote from a power cut.
 */
export const MACOS_DURABILITY_CAVEAT =
  "On macOS the flushes it makes stop at the drive's own cache, so a power cut during the migration or right after it can still lose or tear a file it rewrote.";

const CONFIRM_QUESTION = 'Migrate now? [y/N] ';
const PROCEED_QUESTION =
  'Some processes above could not be checked. Type proceed to migrate anyway; anything else cancels: ';
const YES = /^y(es)?$/i;
const PROCEED = 'proceed';

/** A product process appeared while the migration ran; the run stops, incomplete. */
export class MigrationInterruptedError extends Error {
  readonly appeared: readonly IPresenceEntry[];

  constructor(appeared: readonly IPresenceEntry[]) {
    super('A product process started while the migration ran.');
    this.name = 'MigrationInterruptedError';
    this.appeared = appeared;
  }
}

export interface ISecureMigrateOptions extends ISecureOutput {
  /**
   * Asks `question` at this process's terminal and returns what was typed; defaults to asking on
   * stderr and reading the answer from stdin, which the command has checked is a terminal.
   */
  readonly confirm?: (question: string) => Promise<string>;
  /** The steps a migration runs, in order; defaults to {@link MIGRATION_STEPS}. */
  readonly migrationSteps?: readonly IMigrationStep[];
  /** The platform the command answers for, in its caveat and where it refuses; defaults to this one. */
  readonly platform?: NodeJS.Platform;
  /**
   * Whether a person can answer one more question at the end: offered the migrated sessions to mark
   * as theirs. Defaults to whether stdin and stderr are terminals.
   */
  readonly interactive?: boolean;
}

function count(amount: number, noun: string, plural = `${noun}s`): string {
  return `${amount} ${amount === 1 ? noun : plural}`;
}

const WHY_UNCHECKED: Record<NonNullable<IPresenceEntry['unknownBecause']>, string> = {
  'lock-elsewhere': '; may be running on another machine, or through another mount of this one',
  'no-owner-record': '; no readable owner record',
};

function describeProcess(entry: IPresenceEntry): string {
  const host =
    entry.ownerHostname === undefined ? '' : ` on ${nameForTerminal(entry.ownerHostname)}`;
  const who = entry.pid === undefined ? 'a process' : `pid ${entry.pid}${host}`;
  const why = entry.unknownBecause === undefined ? '' : WHY_UNCHECKED[entry.unknownBecause];
  return `${who} (${entry.mode}${why})`;
}

const HISTORY_REPLACED =
  'replaced by another compaction while this one ran, so this one replaced nothing; run this again.';
const HISTORY_REMOVED = 'removed while this compaction ran, so nothing was put in its place.';

function historyLeftAsItIs(path: string, reason: TPromptHistoryRefusal): string {
  const because = reason === 'hard-linked' ? 'it has another name too' : 'it is not a regular file';
  return (
    `Prompt history (${path}): left as it is, since ${because} (a link or a synced copy) and ` +
    'replacing it would leave the plaintext in place. Move it aside yourself, then run this again.'
  );
}

function describeInspection(inspection: TPromptHistoryInspection, path: string): string[] {
  if (inspection.status === 'missing') return ['Prompt history: there is none.'];
  if (inspection.status === 'refused') return [historyLeftAsItIs(path, inspection.reason)];
  const { plainLines, sealedLines, unreadableLines } = inspection;
  return [
    `Prompt history (${path}): ${count(plainLines + sealedLines + unreadableLines, 'line')} — ` +
      `${plainLines} plain, ${sealedLines} sealed, ${unreadableLines} that do not open here.`,
    '  Every entry is rewritten sealed, one per line, under one key; what does not open is kept as it is.',
  ];
}

function describeCompaction(
  result: Exclude<TPromptHistoryCompaction, { readonly status: 'refused' }>,
  path: string,
): IMigrationStepOutcome {
  if (result.status === 'missing')
    return { lines: ['Prompt history: there is none.'], complete: true };
  if (result.status === 'replaced') {
    return { lines: [`Prompt history (${path}): ${HISTORY_REPLACED}`], complete: false };
  }
  // Deleted meanwhile, its plaintext went with it.
  if (result.status === 'removed') {
    return { lines: [`Prompt history (${path}): ${HISTORY_REMOVED}`], complete: true };
  }
  const caughtUp = result.caughtUp === 0 ? '' : `, ${result.caughtUp} appended meanwhile`;
  const lines = [
    `Prompt history (${path}): ${count(result.entries, 'entry', 'entries')} sealed, one per line, ` +
      `under one key (${result.fromPlain} were plain${caughtUp}).`,
  ];
  if (result.carriedOver > 0) {
    lines.push(`  ${count(result.carriedOver, 'line')} that do not open here kept as they are.`);
  }
  if (result.droppedTail) {
    lines.push('  An unfinished line at the end, which no reader shows, was dropped.');
  }
  if (result.plainLinesAfter > 0) {
    lines.push(
      `  ${count(result.plainLinesAfter, 'plain line')} reached it meanwhile from a process this ` +
        'command cannot see (an older build); quit it and run this again.',
    );
  }
  if (result.catchUpFailed !== undefined) {
    lines.push(
      `  The catch-up stopped (${result.catchUpFailed.reason}) with ` +
        `${count(result.catchUpFailed.unreadBytes, 'byte')} appended to the replaced history unread; ` +
        'those prompts are still in their session records.',
    );
  }
  return {
    lines,
    complete:
      result.carriedOver === 0 &&
      result.plainLinesAfter === 0 &&
      result.catchUpFailed === undefined,
  };
}

/** Compacts the prompt history: what `secure compact` does alone and the first thing a migration does. */
const promptHistoryStep: IMigrationStep = {
  title: 'the prompt history',
  plan: (context) => {
    const inspection = inspectProductPromptHistory(context.productRuntime, context.holder);
    return {
      lines: describeInspection(inspection, userPaths(context.productRuntime).history),
      complete:
        inspection.status === 'missing' ||
        (inspection.status === 'present' && inspection.unreadableLines === 0),
    };
  },
  run: async (context) => {
    const path = userPaths(context.productRuntime).history;
    const result = await compactProductPromptHistory(context.productRuntime, context.holder, {
      beforeCommit: context.recheckPresence,
    });
    // Left as it is, the history still holds its plaintext: the run is not complete.
    if (result.status === 'refused') {
      return { lines: [historyLeftAsItIs(path, result.reason)], complete: false };
    }
    return describeCompaction(result, path);
  },
};

/**
 * What a migration converts, in order: the prompt history first (the compaction `secure compact`
 * runs alone), then the stores `migration-steps.ts` converts — the user's session records, the
 * subagent transcripts, the trusted projects' state — and last the leftovers.
 */
export function createMigrationSteps(
  options: IStoreMigrationStepOptions = {},
): readonly IMigrationStep[] {
  return Object.freeze([promptHistoryStep, ...createStoreMigrationSteps(options)]);
}

/** What a migration converts, in order (see {@link createMigrationSteps}). */
export const MIGRATION_STEPS: readonly IMigrationStep[] = createMigrationSteps();

function caveat(platform: NodeJS.Platform): string[] {
  const sentences =
    platform === 'darwin' ? [...MIGRATION_CAVEAT, MACOS_DURABILITY_CAVEAT] : MIGRATION_CAVEAT;
  return ['Caveat:', ...sentences.map((sentence) => `  ${sentence}`)];
}

function renderPlan(
  options: ISecureMigrateOptions,
  reports: readonly IMigrationStepReport[],
  others: readonly IPresenceEntry[],
  dryRun: boolean,
  action: 'migrate' | 'enable' = 'migrate',
): string {
  const runtime = options.productRuntime;
  const lines = [
    `${runtime.vocabulary.cliName} secure ${action}${dryRun ? ' --dry-run' : ''}: plan`,
  ];
  for (const report of reports) lines.push(...report.lines.map((line) => `  ${line}`));
  const alive = others.filter((entry) => entry.liveness === 'alive');
  const unknown = others.filter((entry) => entry.liveness === 'unknown');
  if (alive.length > 0) {
    lines.push(
      'These processes use the stored conversations, and a migration refuses while they run:',
    );
    lines.push(...alive.map((entry) => `  ${describeProcess(entry)}`));
  }
  if (unknown.length > 0) {
    lines.push(
      'These processes could not be checked from here (their lock is kept on another machine or mount, or their owner record cannot be read); continuing past them takes typing proceed:',
    );
    lines.push(...unknown.map((entry) => `  ${describeProcess(entry)}`));
  }
  lines.push(
    `Quit every ${runtime.vocabulary.displayName} window before you continue, including ones started by an older build and ones that said they could not mark themselves: those are not visible here and may write plaintext again.`,
    ...caveat(options.platform ?? process.platform),
  );
  return `${lines.join('\n')}\n`;
}

function renderSummary(
  options: ISecureMigrateOptions,
  results: readonly string[],
  ending: 'done' | 'incomplete' | 'failed' | 'stopped',
  action: 'migrate' | 'enable' = 'migrate',
): string {
  const cliName = options.productRuntime.vocabulary.cliName;
  const lines = [`${cliName} secure ${action}: ${ending}`, ...results.map((line) => `  ${line}`)];
  if (ending === 'incomplete') {
    lines.push(
      `Something changed while it ran, a step stopped early, something above must be moved aside first, or plaintext was left because a process that could not be checked may still use it (run it again once those processes are gone); then run \`${cliName} secure ${action}\` again to finish.`,
    );
  }
  lines.push(...caveat(options.platform ?? process.platform));
  return `${lines.join('\n')}\n`;
}

/**
 * What a person typed for `question`, or the line that says why there is no answer and that
 * `standing` holds. It ends the command there: nothing goes on without an answer.
 */
async function answerTo(
  question: string,
  standing: string,
  options: ISecureMigrateOptions,
): Promise<{ readonly answer: string } | { readonly stopped: string }> {
  const confirm =
    options.confirm ??
    ((asked: string) => askOnTerminal(asked, { on: 'stderr', unanswered: standing }));
  try {
    return { answer: (await confirm(question)).trim() };
  } catch (error) {
    if (error instanceof QuestionNotAnsweredError) return { stopped: `${error.message}\n` };
    const why = error instanceof Error ? error.name : 'unknown';
    return { stopped: `The answer could not be read (${why}). ${standing}\n` };
  }
}

/**
 * Unlocks `holder` at the terminal as `secure verify` does. Returns the exit status when the command
 * ends here, or whether a swapped sealing key was found and repaired (the warning already shown).
 */
async function unlockForWriting(
  store: IKeyringStore,
  terminalSession: ISecretTerminalSession,
  holder: KeyHolder,
  options: ISecureOutput,
): Promise<number | { readonly repaired: boolean }> {
  const before = store.load();
  if (before.status === 'missing') return missingKeyring(store, options);
  let opened: Awaited<ReturnType<typeof unlockAtTerminal>>;
  try {
    opened = await terminalSession.run((terminal) =>
      unlockAtTerminal(terminal, holder, 'passphrase'),
    );
  } catch (error) {
    if (!(error instanceof SealingKeyMismatchError)) throw error;
    options.stderr(
      `${describeMismatchFailure(error, options.productRuntime.vocabulary.cliName)}\n`,
    );
    warnSealingKeyMismatch(store, options, mismatchOf(error));
    return EXIT_SEALING_KEY_MISMATCH_INCOMPLETE;
  }
  if (opened === undefined) {
    options.stderr('The keyring was not unlocked. Nothing was changed.\n');
    return EXIT_FAILED;
  }
  if (opened.sealingKey !== 'repaired') return { repaired: false };
  const repaired = warnSealingKeyMismatch(store, options, {
    stored: fingerprintOf(before.keyring),
    derived: fingerprint(holder.sealingPublicKey()),
  });
  // Sealing follows the verified key either way; a file still holding another key stops the command.
  return repaired ? { repaired: true } : EXIT_SEALING_KEY_MISMATCH_INCOMPLETE;
}

/** `secure verify`'s rule: a repaired key makes a completed command exit 2, any other ending 4. */
function withRepair(code: number, repaired: boolean): number {
  if (!repaired) return code;
  return code === EXIT_OK ? EXIT_SEALING_KEY_REPAIRED : EXIT_SEALING_KEY_MISMATCH_INCOMPLETE;
}

async function planSteps(
  steps: readonly IMigrationStep[],
  context: IMigrationContext,
): Promise<IMigrationStepReport[]> {
  const reports: IMigrationStepReport[] = [];
  for (const step of steps) reports.push(await step.plan(context));
  return reports;
}

/** Runs `work`; a failure is said on stderr, with nothing changed, and answers `EXIT_FAILED`. */
async function orFailed<T>(
  options: ISecureOutput,
  what: string,
  work: () => Promise<T>,
): Promise<T | typeof EXIT_FAILED> {
  try {
    return await work();
  } catch (error) {
    options.stderr(
      `${what} (${error instanceof Error ? error.name : 'unknown'}). Nothing was changed.\n`,
    );
    return EXIT_FAILED;
  }
}

async function dryRun(
  holder: KeyHolder,
  steps: readonly IMigrationStep[],
  options: ISecureMigrateOptions,
  repaired: boolean,
): Promise<number> {
  const runtime = options.productRuntime;
  const others = listProductPresence(runtime, { sweep: false });
  const reports = await orFailed(options, 'The plan could not be made', () =>
    planSteps(steps, {
      productRuntime: runtime,
      holder,
      recheckPresence: () => {},
      mayDeleteLeftovers: !others.some((entry) => entry.liveness === 'unknown'),
      startedAt: Date.now(),
    }),
  );
  if (reports === EXIT_FAILED) return EXIT_FAILED;
  options.stdout(renderPlan(options, reports, others, true));
  const incomplete = reports.some((report) => report.complete === false);
  options.stdout(
    `${incomplete ? 'Migration would remain incomplete. ' : ''}` +
      (repaired
        ? 'Dry run: nothing else was changed; unlocking repaired the keyring file, as the warning says.\n'
        : 'Dry run: nothing was changed.\n'),
  );
  return incomplete ? EXIT_INCOMPLETE : EXIT_OK;
}

/** The sessions one step sealed from plaintext, and the step's title, which names them when they cannot be marked. */
interface IStepMigratedSessions {
  readonly title: string;
  readonly sessions: IMigratedSessions;
}

async function runSteps(
  steps: readonly IMigrationStep[],
  context: IMigrationContext,
): Promise<{
  readonly results: string[];
  readonly ending: 'done' | 'incomplete' | 'failed';
  readonly migrated: readonly IStepMigratedSessions[];
}> {
  const results: string[] = [];
  const migrated: IStepMigratedSessions[] = [];
  let incomplete = false;
  for (const step of steps) {
    try {
      context.recheckPresence();
      const outcome = await step.run(context);
      results.push(...outcome.lines);
      if (outcome.migratedSessions !== undefined) {
        migrated.push({ title: step.title, sessions: outcome.migratedSessions });
      }
      if (!outcome.complete) incomplete = true;
    } catch (error) {
      if (!(error instanceof MigrationInterruptedError)) {
        results.push(
          `Stopped at ${step.title}: it failed (${error instanceof Error ? error.name : 'unknown'}).`,
        );
        return { results, ending: 'failed', migrated };
      }
      results.push(
        `Stopped before changing ${step.title}: ${count(error.appeared.length, 'process', 'processes')} started meanwhile:`,
        ...error.appeared.map((entry) => `  ${describeProcess(entry)}`),
      );
      return { results, ending: 'incomplete', migrated };
    }
  }
  return { results, ending: incomplete ? 'incomplete' : 'done', migrated };
}

/** The question a finished, interactive migration asks about the sessions it sealed from plaintext. */
export function acceptMigratedQuestion(amount: number): string {
  const sessions = amount === 1 ? 'the 1 migrated session' : `the ${amount} migrated sessions`;
  return (
    `Mark ${sessions} as yours? They came from plaintext files that any program of your user ` +
    'could have written. [y/N] '
  );
}

/** What a migration says of the sessions it sealed from plaintext and nobody marked as the owner's. */
export function migratedUnverifiedMessage(amount: number): string {
  const sessions =
    amount === 1 ? 'The 1 migrated session is' : `The ${amount} migrated sessions are`;
  return (
    `${sessions} unverified: they came from plaintext files that any program of your user could ` +
    'have written. Each asks whether it is yours the first time it is resumed.\n'
  );
}

/** What holds when nobody answers whether the migrated sessions are theirs. */
function migratedUnansweredMessage(amount: number, enabling: string | undefined): string {
  const sessions =
    amount === 1 ? 'the 1 migrated session is' : `the ${amount} migrated sessions are`;
  return (
    `The migration is done, but ${sessions} not marked as yours; each asks whether it is yours the ` +
    'first time it is resumed.' +
    (enabling === undefined
      ? ''
      : ' Secure conversations are not on, and no session starts until they are: run ' +
        `\`${enabling}\` again to go on from there.`)
  );
}

/**
 * Once a migration finished, offers once to mark the sessions it sealed from plaintext as the
 * owner's: sealing says nothing about who wrote them, so only the person can. Only a run that
 * finished, with a person to answer, asks; any other says they are unverified. A yes raises exactly
 * the bytes the run sealed, after checking no product process appeared meanwhile. No answer ends the
 * command, which is told what to say then; `enabling` is the command that would have gone on.
 */
async function offerMigratedSessions(
  migrated: readonly IStepMigratedSessions[],
  ending: 'done' | 'incomplete' | 'failed',
  context: IMigrationContext,
  options: ISecureMigrateOptions,
  enabling?: string,
): Promise<{ readonly stopped: string } | undefined> {
  const amount = migrated.reduce((sum, batch) => sum + batch.sessions.count, 0);
  if (amount === 0) return undefined;
  const interactive =
    options.interactive ?? (process.stdin.isTTY === true && process.stderr.isTTY === true);
  if (ending !== 'done' || !interactive) {
    options.stdout(migratedUnverifiedMessage(amount));
    return undefined;
  }
  const reply = await answerTo(
    acceptMigratedQuestion(amount),
    migratedUnansweredMessage(amount, enabling),
    options,
  );
  if ('stopped' in reply) return reply;
  if (!YES.test(reply.answer)) {
    options.stdout(migratedUnverifiedMessage(amount));
    return undefined;
  }
  try {
    context.recheckPresence();
  } catch (error) {
    if (!(error instanceof MigrationInterruptedError)) throw error;
    options.stdout(
      `Not marked: ${count(error.appeared.length, 'process', 'processes')} started meanwhile. ` +
        migratedUnverifiedMessage(amount),
    );
    return undefined;
  }
  let adopted = 0;
  let locked = 0;
  let changed = 0;
  const held: string[] = [];
  const unmarked: IUnmarkedSessions[] = [];
  // Each step's sessions are marked on their own: one that cannot be reached does not stop the rest.
  for (const { title, sessions } of migrated) {
    try {
      const result = sessions.adopt();
      adopted += result.adopted;
      locked += result.locked;
      changed += result.changed;
      held.push(...result.held);
      unmarked.push(...result.unmarked);
    } catch (error) {
      unmarked.push({
        where: title,
        count: sessions.count,
        failure: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  options.stdout(`${markedMessage(adopted, locked, changed, held, unmarked)}\n`);
  return undefined;
}

/**
 * What a marking says it did: the marked, the ones the keys locked before, the changed, the ones open
 * in another process, and each store it could not reach.
 */
function markedMessage(
  adopted: number,
  locked: number,
  changed: number,
  held: readonly string[],
  unmarked: readonly IUnmarkedSessions[],
): string {
  const parts = [`Marked ${count(adopted, 'migrated session')} as yours.`];
  if (locked > 0) {
    parts.push(
      locked === 1
        ? '1 more was not marked: the keys locked during the run; resume it to mark it.'
        : `${locked} more were not marked: the keys locked during the run; resume each to mark it.`,
    );
  }
  if (changed > 0) {
    parts.push(
      `${count(changed, 'other')} changed after this run sealed ${changed === 1 ? 'it and stays' : 'them and stay'} unverified.`,
    );
  }
  if (held.length > 0) {
    parts.push(
      `Not marked, since open in another process: ${held.join(', ')}; ` +
        `${held.length === 1 ? 'it stays' : 'they stay'} unverified.`,
    );
  }
  for (const { where, count: amount, failure } of unmarked) {
    parts.push(
      `The ${count(amount, 'migrated session')} of ${where} could not be marked (${failure}); ` +
        `${amount === 1 ? 'it stays' : 'they stay'} unverified.`,
    );
  }
  return parts.join(' ');
}

/**
 * Refuses, on stderr, while another process stands in the way: one alive, or another migration or
 * compaction it cannot show gone. Returns whether it refused.
 */
function refuseOthers(
  found: readonly IPresenceEntry[],
  options: ISecureOutput,
  doing: string,
): boolean {
  const displayName = options.productRuntime.vocabulary.displayName;
  const migrations = found.filter((entry) => entry.kind === 'migration');
  const alive = found.filter((entry) => entry.kind === 'process' && entry.liveness === 'alive');
  if (migrations.length > 0) {
    options.stderr(
      [
        `Another migration or compaction of the stored conversations is running, or cannot be shown to have ended; run ${doing} again once it has (remove its marker yourself only if you are sure none runs). Nothing was changed.`,
        ...migrations.map((entry) => `  ${describeProcess(entry)}: ${entry.path}`),
      ].join('\n') + '\n',
    );
    return true;
  }
  if (alive.length > 0) {
    options.stderr(
      [
        `Other ${displayName} processes are using the stored conversations; quit them and run ${doing} again. Nothing was changed.`,
        ...alive.map((entry) => `  ${describeProcess(entry)}`),
      ].join('\n') + '\n',
    );
    return true;
  }
  return false;
}

async function migrateUnder(
  marker: IProductMigrationMarker,
  holder: KeyHolder,
  steps: readonly IMigrationStep[],
  options: ISecureMigrateOptions,
  repaired: boolean,
  activation?: {
    readonly beforeRun: () => void;
    readonly afterRun: (context: IMigrationContext) => Promise<void>;
  },
): Promise<number> {
  const runtime = options.productRuntime;
  const found = marker.others();
  if (activation !== undefined && found.length > 0) {
    options.stderr(
      'Secure conversations cannot be enabled while another product process or migration is active or uncertain. Close every current-version process and try again.\n',
    );
    return EXIT_FAILED;
  }
  if (activation !== undefined) {
    const journals = reportLegacyManagedJournals(runtime);
    if (!journals.complete) {
      options.stderr(
        `Secure conversations cannot be enabled while managed execution journals remain.\n${journals.lines.join('\n')}\n`,
      );
      return EXIT_INCOMPLETE;
    }
  }
  if (refuseOthers(found, options, 'this')) return EXIT_FAILED;
  // What is left are processes that cannot be checked, accepted only by typing `proceed`; anything
  // else that appears stops the run.
  const accepted = new Set(found.map((entry) => entry.path));
  const context: IMigrationContext = {
    productRuntime: runtime,
    holder,
    mayDeleteLeftovers: found.length === 0,
    startedAt: marker.writtenAt,
    recheckPresence: () => {
      const appeared = marker
        .others()
        .filter((entry) => entry.liveness === 'alive' || !accepted.has(entry.path));
      if (appeared.length > 0) throw new MigrationInterruptedError(appeared);
    },
  };
  const reports = await orFailed(options, 'The plan could not be made', () =>
    planSteps(steps, context),
  );
  if (reports === EXIT_FAILED) return EXIT_FAILED;
  options.stdout(
    renderPlan(options, reports, found, false, activation === undefined ? 'migrate' : 'enable'),
  );
  const needsProceed = found.length > 0;
  const standing = repaired
    ? 'Nothing else was changed; unlocking repaired the keyring file, as the warning says.'
    : 'Nothing was changed.';
  const reply = await answerTo(
    needsProceed ? PROCEED_QUESTION : CONFIRM_QUESTION,
    standing,
    options,
  );
  if ('stopped' in reply) {
    options.stderr(reply.stopped);
    return EXIT_FAILED;
  }
  if (needsProceed ? reply.answer !== PROCEED : !YES.test(reply.answer)) {
    options.stderr(`Cancelled. ${standing}\n`);
    return EXIT_FAILED;
  }
  activation?.beforeRun();
  const { results, ending, migrated } = await runSteps(steps, context);
  if (activation !== undefined) {
    const left = await offerMigratedSessions(
      migrated,
      ending,
      context,
      options,
      `${runtime.vocabulary.cliName} secure enable`,
    );
    if (left !== undefined) {
      options.stdout(renderSummary(options, results, 'stopped', 'enable'));
      options.stderr(left.stopped);
      return EXIT_FAILED;
    }
    if (ending === 'done') {
      try {
        await activation.afterRun(context);
      } catch (error) {
        options.stdout(renderSummary(options, results, 'incomplete', 'enable'));
        options.stderr(
          `Secure conversation activation remains in preparation (${error instanceof Error ? error.message : 'unknown error'}). Run secure enable again after resolving it.\n`,
        );
        return EXIT_INCOMPLETE;
      }
      options.stdout('Secure conversations are on. New conversations use the sealed archive.\n');
    } else {
      options.stdout(renderSummary(options, results, ending, 'enable'));
    }
    return ending === 'done' ? EXIT_OK : ending === 'failed' ? EXIT_FAILED : EXIT_INCOMPLETE;
  }
  options.stdout(renderSummary(options, results, ending));
  const left = await offerMigratedSessions(migrated, ending, context, options);
  if (left !== undefined) options.stderr(left.stopped);
  if (left !== undefined || ending === 'failed') return EXIT_FAILED;
  return ending === 'incomplete' ? EXIT_INCOMPLETE : EXIT_OK;
}

/** Explicit opt-in: an interrupted preparation is resumed under the same migration barrier. */
export async function runSecureEnable(
  store: IKeyringStore,
  terminalSession: ISecretTerminalSession,
  options: ISecureMigrateOptions,
): Promise<number> {
  const runtime = options.productRuntime;
  if (runtime.conversationMode === 'secure') {
    options.stdout('Secure conversations are already on.\n');
    return EXIT_OK;
  }
  const holder = new KeyHolder({ store, policy: { idleMs: 0 } });
  let marker: IProductMigrationMarker | undefined;
  try {
    const unlocked = await unlockForWriting(store, terminalSession, holder, options);
    if (typeof unlocked === 'number') return unlocked;
    marker = markerOrRefusal(options, 'secure migrate');
    if (marker === undefined) return withRepair(EXIT_FAILED, unlocked.repaired);
    const code = await migrateUnder(
      marker,
      holder,
      options.migrationSteps ?? MIGRATION_STEPS,
      options,
      unlocked.repaired,
      {
        beforeRun: () => {
          if (runtime.conversationMode === 'plain') {
            writeProductConversationMode(runtime.layout.userRoot, 'plain', 'preparing');
          } else if (readProductConversationMode(runtime.layout.userRoot) !== 'preparing') {
            throw new Error('The secure conversation mode changed during preparation.');
          }
        },
        afterRun: async (context) => {
          const finalPlan = await planSteps(options.migrationSteps ?? MIGRATION_STEPS, context);
          if (finalPlan.some((report) => report.complete === false)) {
            throw new Error('Some legacy conversation data still could not be verified as sealed.');
          }
          await importSealedUserArchive(runtime, holder, context.recheckPresence);
          await importSealedProjectArchives(runtime, holder, context.recheckPresence);
          context.recheckPresence();
          if (!reportLegacyManagedJournals(runtime).complete) {
            throw new Error('Managed execution journals appeared during secure preparation.');
          }
          writeProductConversationMode(runtime.layout.userRoot, 'preparing', 'secure');
        },
      },
    );
    return withRepair(code, unlocked.repaired);
  } finally {
    marker?.release();
    holder.lock('explicit');
  }
}

/** Writes the marker of a migration or a compaction, or says on stderr why it could not be written. */
function markerOrRefusal(
  options: ISecureOutput,
  mode: TProductMigrationMode,
): IProductMigrationMarker | undefined {
  try {
    return writeProductMigrationMarker(options.productRuntime, { mode });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    options.stderr(
      `The ${mode === 'secure compact' ? 'compaction' : 'migration'} marker could not be written in ${options.productRuntime.layout.userPaths.presence} (${code}). Nothing was changed.\n`,
    );
    return undefined;
  }
}

/** `secure migrate [--dry-run]`, once the dispatcher has checked secure mode and the terminal. */
export async function runSecureMigrate(
  store: IKeyringStore,
  terminalSession: ISecretTerminalSession,
  dryRunOnly: boolean,
  options: ISecureMigrateOptions,
): Promise<number> {
  const holder = new KeyHolder({ store, policy: { idleMs: 0 } });
  let marker: IProductMigrationMarker | undefined;
  try {
    const unlocked = await unlockForWriting(store, terminalSession, holder, options);
    if (typeof unlocked === 'number') return unlocked;
    const steps = options.migrationSteps ?? MIGRATION_STEPS;
    if (dryRunOnly) {
      return withRepair(await dryRun(holder, steps, options, unlocked.repaired), unlocked.repaired);
    }
    marker = markerOrRefusal(options, 'secure migrate');
    if (marker === undefined) return withRepair(EXIT_FAILED, unlocked.repaired);
    return withRepair(
      await migrateUnder(marker, holder, steps, options, unlocked.repaired),
      unlocked.repaired,
    );
  } finally {
    marker?.release();
    holder.lock('explicit');
  }
}

/** `secure compact`, once the dispatcher has checked secure mode and the terminal. */
export async function runSecureCompact(
  store: IKeyringStore,
  terminalSession: ISecretTerminalSession,
  options: ISecureOutput,
): Promise<number> {
  const holder = new KeyHolder({ store, policy: { idleMs: 0 } });
  let marker: IProductMigrationMarker | undefined;
  try {
    const unlocked = await unlockForWriting(store, terminalSession, holder, options);
    if (typeof unlocked === 'number') return unlocked;
    marker = markerOrRefusal(options, 'secure compact');
    if (marker === undefined) return withRepair(EXIT_FAILED, unlocked.repaired);
    const others = marker.others().filter((entry) => entry.kind === 'migration');
    if (refuseOthers(others, options, 'this')) return withRepair(EXIT_FAILED, unlocked.repaired);
    const runtime = options.productRuntime;
    const path = userPaths(runtime).history;
    const result = await orFailed(options, 'The compaction failed', () =>
      compactProductPromptHistory(runtime, holder),
    );
    if (result === EXIT_FAILED) return withRepair(EXIT_FAILED, unlocked.repaired);
    if (result.status === 'refused') {
      options.stderr(`${historyLeftAsItIs(path, result.reason)}\n`);
      return withRepair(EXIT_INCOMPLETE, unlocked.repaired);
    }
    const outcome = describeCompaction(result, path);
    options.stdout(`${outcome.lines.join('\n')}\n`);
    return withRepair(outcome.complete ? EXIT_OK : EXIT_INCOMPLETE, unlocked.repaired);
  } finally {
    marker?.release();
    holder.lock('explicit');
  }
}
