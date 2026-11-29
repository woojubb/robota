import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';

import {
  encodeHostLine,
  parseWorkerLine,
  type IRoleInit,
  type IRoundtableInit,
  type TRoundtableSelector,
  type IWorkerInit,
  type IWorkerResult,
  type TJsonObject,
} from './outcome-coding-protocol.js';
import {
  createCodingRelay,
  type IRelayLogEntry,
  type IRelayGate,
  type IRelayPolicy,
  type TUpstream,
} from './outcome-coding-relay.js';
import { scoreTrial, type ITrialReport, type ITrialScore } from './outcome-coding-score.js';
import {
  BASELINE_SETTINGS,
  codingSystemPrompt,
  forcedRequestFields,
} from './outcome-coding-settings.js';
import {
  materializeTask,
  writeObservationOnce,
  type ICodingObservation,
} from './outcome-coding-verify.js';
import type { ICodingTask } from './outcome-coding-tasks.js';
import { measureTrial, type ITrialMeasures } from './outcome-delegation-measures.js';
import {
  CHILD_ROLES,
  createRoleRegistry,
  delegationParentPrompt,
  delegationRoles,
  MAX_CHILD_JOBS,
  PARENT_ROLE,
  unionTools,
} from './outcome-delegation-roles.js';
import {
  ROUNDTABLE_MAX_TURNS,
  roundtableRoles,
  SELECTOR_ROLE,
} from './outcome-roundtable-roles.js';

/** Where the worker sees the task tree, its throwaway git repository and its disposable state. */
export interface IWorkerPaths {
  readonly projectDir: string;
  readonly gitRoot: string;
  readonly homeDir: string;
  readonly stateDir: string;
}

/** Paths inside the worker container: only the tree is a host mount. */
export const CONTAINER_PATHS: IWorkerPaths = Object.freeze({
  projectDir: '/work/project',
  gitRoot: '/work',
  homeDir: '/tmp/home',
  stateDir: '/tmp/state',
});

export interface IWorkerLimits {
  readonly memory: string;
  readonly cpus: string;
  readonly pids: number;
}

export const DEFAULT_WORKER_LIMITS: IWorkerLimits = { memory: '1g', cpus: '2', pids: 128 };

export interface IWorkerContainerInput {
  readonly name: string;
  readonly image: string;
  /** Absolute host directory holding the task tree. */
  readonly root: string;
  readonly limits?: IWorkerLimits;
  /** Replaces the image's default command (used by the isolation canaries). */
  readonly command?: readonly string[];
}

/**
 * Arguments after `docker` for the worker container: no network, read-only root filesystem,
 * no capabilities, non-root, bounded resources, and memory-backed scratch space. The task tree is
 * the only host path mounted. No environment variable is passed: the container gets no credential
 * and takes its home and state locations from the init message. Pure data.
 */
export function buildWorkerContainerArgs(input: IWorkerContainerInput): string[] {
  const limits = input.limits ?? DEFAULT_WORKER_LIMITS;
  return [
    'run',
    '--rm',
    '-i',
    '--name',
    input.name,
    '--label',
    'robota.eval=coding-worker',
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    '1000:1000',
    '--pids-limit',
    String(limits.pids),
    '--memory',
    limits.memory,
    '--memory-swap',
    limits.memory,
    '--cpus',
    limits.cpus,
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,noexec,size=134217728',
    '--tmpfs',
    `${CONTAINER_PATHS.gitRoot}:rw,nosuid,nodev,noexec,size=33554432,uid=1000,gid=1000,mode=0755`,
    '-v',
    `${resolve(input.root)}:${CONTAINER_PATHS.projectDir}:rw`,
    input.image,
    ...(input.command ?? []),
  ];
}

/** The tree the worker starts from: writable by the container user, protected files untouched. */
export function materializeWorkerTree(task: ICodingTask, root: string): void {
  materializeTask(task, root, 'broken');
  const directories = new Set<string>([root]);
  for (const path of Object.keys(task.files)) {
    let directory = join(root, path, '..');
    while (directory.length >= root.length && !directories.has(directory)) {
      directories.add(directory);
      directory = join(directory, '..');
    }
  }
  for (const directory of directories) chmodSync(directory, 0o777);
  // The container user may be a different user than the host's: allowed files must be writable.
  for (const path of task.allowed) {
    if (path in task.files) chmodSync(join(root, path), 0o666);
  }
}

export interface IWorkerProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Resolves when the process has exited. */
  readonly exited: Promise<number | null>;
  /** Stops the worker and anything it started. */
  kill(): void;
}

export interface IWorkerLaunch {
  readonly worker: IWorkerProcess;
  readonly paths: IWorkerPaths;
}

export interface ILaunchInput {
  readonly name: string;
  /** Directory that holds this trial; the tree is `tree` inside it. */
  readonly trialDir: string;
  readonly tree: string;
}

/** Starts the worker in the locked-down container; the host never runs a model's work itself. */
export function createDockerLauncher(image: string, limits?: IWorkerLimits) {
  return (input: ILaunchInput): IWorkerLaunch => {
    const child = spawn(
      'docker',
      buildWorkerContainerArgs({
        name: input.name,
        image,
        root: input.tree,
        ...(limits === undefined ? {} : { limits }),
      }),
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const exited = new Promise<number | null>((done) => {
      child.on('close', (code) => done(code));
      child.on('error', () => done(null));
    });
    return {
      paths: CONTAINER_PATHS,
      worker: {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        exited,
        kill: () => {
          spawnSync('docker', ['rm', '-f', input.name], { stdio: 'ignore', timeout: 15_000 });
          child.kill('SIGKILL');
        },
      },
    };
  };
}

/** Per-trial call cap, equal for every arm. */
export const DEFAULT_TRIAL_CALL_CAP = 20;

/** Selects the delegation arm for a trial; absent means the single-agent arm. */
export interface IDelegationTrialSpec {
  /** Most child jobs; defaults to the arm's limit of three. */
  readonly maxJobs?: number;
  /** Replaces the standard roles; used by controls that break one on purpose. */
  readonly roles?: readonly IRoleInit[];
}

/** Selects a roundtable arm for a trial: two participants and how the next speaker is chosen. */
export interface IRoundtableTrialSpec {
  readonly selector: TRoundtableSelector;
  /** Most participant turns; defaults to the arm's bound. */
  readonly maxTurns?: number;
  /** Replaces the standard roles; used by controls that break one on purpose. */
  readonly roles?: readonly IRoleInit[];
}

/** A role that runs on its own model and provider route instead of the trial's. */
export interface IRoleRoute {
  readonly model: string;
  /** Provider routing fields merged into the role's forwarded requests instead of the trial's. */
  readonly routeOptions?: TJsonObject;
}

export interface ITrialSpec {
  readonly task: ICodingTask;
  readonly model: string;
  readonly endpoint: string;
  /** Provider routing fields, merged into every forwarded request. */
  readonly routeOptions?: TJsonObject;
  /** Roles on their own routes, by role name; every other role uses the trial's. */
  readonly roleRoutes?: Readonly<Record<string, IRoleRoute>>;
  readonly upstream: TUpstream;
  /** Admission control for a paid upstream (the spend ledger); absent offline. */
  readonly gate?: IRelayGate;
  readonly launch: (input: ILaunchInput) => IWorkerLaunch;
  readonly verify: (task: ICodingTask, tree: string) => Promise<ICodingObservation>;
  /** Host directory (mountable by the container daemon) that holds the trial's directory. */
  readonly baseDir: string;
  /** The trial's deadline: no request is forwarded after it, and the worker is stopped shortly after. */
  readonly deadlineMs?: number;
  readonly policy?: Partial<Pick<IRelayPolicy, 'allowedTools' | 'maxBodyBytes' | 'model'>>;
  /** Most upstream attempts in the trial, every arm alike; defaults to the shared cap. */
  readonly maxCalls?: number;
  readonly delegation?: IDelegationTrialSpec;
  readonly roundtable?: IRoundtableTrialSpec;
  /** When set, the verifier's observation is written here exactly once, named after the trial. */
  readonly evidenceFile?: string;
  readonly trialName: string;
}

export interface ITrialRecord {
  readonly taskId: string;
  readonly report: ITrialReport;
  readonly score: ITrialScore;
  readonly observation: ICodingObservation;
  readonly result: IWorkerResult | undefined;
  readonly relayLog: readonly IRelayLogEntry[];
  readonly upstreamAttempts: number;
  /** The trial hit its call cap; it ends as failed and stays in the denominator. */
  readonly capReached: boolean;
  /** Spend by role, written into the observation file when there is one. */
  readonly measures: ITrialMeasures;
  /** Why the spend gate (or role attribution) stopped the run, when it did. */
  readonly stopReason?: string;
  readonly elapsedMs: number;
  /** Worker output that was not protocol messages, bounded. */
  readonly diagnostics: readonly string[];
  readonly cleanupError?: string;
}

/** Largest request body the relay forwards; also bounds the credit one reservation may need. */
export const MAX_BODY_BYTES = 160_000;
/** What a protocol line carries besides the request body: prefix, ids, url and framing. */
const LINE_OVERHEAD_BYTES = 16_384;
const STDERR_LINE_LIMIT = 65_536;
const KILL_GRACE_MS = 15_000;
const MAX_DIAGNOSTICS = 8;
const MAX_DIAGNOSTIC_CHARS = 1_500;

/**
 * Splits a stream into lines without ever holding more than `limit` characters of one line. A
 * longer line is dropped as a whole (to its newline) and reported once through `onOverflow`; the
 * partial text is never passed on, so a worker cannot grow the host's memory by never ending a line.
 */
export function readBoundedLines(
  stream: Readable,
  limit: number,
  onLine: (line: string) => void,
  onOverflow: () => void,
): void {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let dropping = false;
  const consume = (text: string): void => {
    let rest = text;
    for (;;) {
      const newline = rest.indexOf('\n');
      if (newline === -1) {
        if (dropping) return;
        pending += rest;
        if (pending.length > limit) {
          pending = '';
          dropping = true;
          onOverflow();
        }
        return;
      }
      const head = rest.slice(0, newline);
      rest = rest.slice(newline + 1);
      if (dropping) {
        dropping = false;
        continue;
      }
      const line = pending + head;
      pending = '';
      if (line.length > limit) onOverflow();
      else onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
    }
  };
  stream.on('data', (chunk: Buffer | string) => {
    consume(typeof chunk === 'string' ? chunk : decoder.write(chunk));
  });
  stream.on('end', () => {
    const tail = decoder.end();
    if (tail.length > 0) consume(tail);
    if (pending.length > 0 && !dropping) onLine(pending);
  });
  stream.on('error', () => undefined);
}

/**
 * Runs one trial: builds the task tree, starts the worker, relays its model requests through the
 * validating relay, then observes the finished tree with the independent verifier and scores it.
 * The agent's own claim is data only; the verdict comes from the observation.
 */
export async function runTrial(spec: ITrialSpec): Promise<ITrialRecord> {
  const deadlineMs = spec.deadlineMs ?? BASELINE_SETTINGS.abortAfterMs;
  const trialDir = mkdtempSync(join(spec.baseDir, '.coding-trial-'));
  chmodSync(trialDir, 0o755);
  const tree = join(trialDir, 'project');
  mkdirSync(tree, { mode: 0o777 });
  const diagnostics: string[] = [];
  const started = Date.now();
  let cleanupError: string | undefined;
  let record: ITrialRecord | undefined;
  try {
    materializeWorkerTree(spec.task, tree);
    const launched = spec.launch({ name: spec.trialName, trialDir, tree });
    const worker = launched.worker;
    const maxJobs = spec.delegation?.maxJobs ?? MAX_CHILD_JOBS;
    const delegation =
      spec.delegation === undefined
        ? undefined
        : [...(spec.delegation.roles ?? delegationRoles(launched.paths.projectDir))];
    const table = spec.roundtable;
    // A roundtable role on its own route names its own model, which the relay then requires of it.
    const routed = (role: IRoleInit): IRoleInit => {
      const route = spec.roleRoutes?.[role.name];
      return route === undefined ? role : { ...role, model: route.model };
    };
    const tableRoles =
      table === undefined
        ? undefined
        : (table.roles ?? roundtableRoles(launched.paths.projectDir, table.selector)).map(routed);
    const roundtable: IRoundtableInit | undefined =
      table === undefined || tableRoles === undefined
        ? undefined
        : {
            selector: table.selector,
            participants: tableRoles.filter((role) => role.name !== SELECTOR_ROLE),
            ...(tableRoles.some((role) => role.name === SELECTOR_ROLE)
              ? {
                  selectorRole: tableRoles.find((role) => role.name === SELECTOR_ROLE) as IRoleInit,
                }
              : {}),
            maxTurns: table.maxTurns ?? ROUNDTABLE_MAX_TURNS,
          };
    const roles = delegation ?? tableRoles;
    if (delegation !== undefined && spec.roleRoutes !== undefined) {
      throw new Error('Per-role routes apply to the roundtable roles only');
    }
    const relay = createCodingRelay(
      {
        endpoint: spec.endpoint,
        model: spec.model,
        allowedTools: BASELINE_SETTINGS.allowedTools,
        forced: forcedRequestFields(spec.routeOptions),
        maxBodyBytes: MAX_BODY_BYTES,
        maxCalls: spec.maxCalls ?? DEFAULT_TRIAL_CALL_CAP,
        ...(roles === undefined ? {} : { roles: createRoleRegistry(roles) }),
        ...(spec.roleRoutes === undefined
          ? {}
          : {
              roleRoutes: Object.fromEntries(
                Object.entries(spec.roleRoutes).map(([role, route]) => [
                  role,
                  { model: route.model, forced: forcedRequestFields(route.routeOptions) },
                ]),
              ),
            }),
        ...spec.policy,
        deadlineAt: started + deadlineMs,
        upstreamTimeoutMs: Math.min(60_000, deadlineMs),
      },
      spec.upstream,
      Date.now,
      spec.gate,
    );
    const stdoutLineLimit = (spec.policy?.maxBodyBytes ?? MAX_BODY_BYTES) + LINE_OVERHEAD_BYTES;
    const init: IWorkerInit = {
      kind: 'init',
      // A roundtable's purpose is the task text itself; the delegation parent gets a procedure.
      prompt:
        delegation === undefined
          ? spec.task.prompt
          : delegationParentPrompt(spec.task.prompt, maxJobs),
      model: spec.model,
      endpoint: spec.endpoint,
      ...launched.paths,
      // Each roundtable participant carries its own system message; this one is unused there.
      systemPrompt:
        delegation === undefined
          ? codingSystemPrompt(launched.paths.projectDir)
          : (delegation.find((role) => role.name === PARENT_ROLE)?.systemPrompt ?? ''),
      allowedTools: roles === undefined ? BASELINE_SETTINGS.allowedTools : unionTools(roles),
      deniedTools: BASELINE_SETTINGS.deniedTools,
      maxTurns: BASELINE_SETTINGS.maxTurns,
      maxTokens: BASELINE_SETTINGS.maxTokens,
      temperature: BASELINE_SETTINGS.temperature,
      abortAfterMs: deadlineMs,
      ...(delegation === undefined
        ? {}
        : { delegation: { parent: PARENT_ROLE, roles: delegation, maxJobs } }),
      ...(roundtable === undefined ? {} : { roundtable }),
    };
    worker.stdin.on('error', () => undefined);
    const noteDiagnostic = (line: string): void => {
      if (diagnostics.length < MAX_DIAGNOSTICS) diagnostics.push(line.slice(-MAX_DIAGNOSTIC_CHARS));
    };
    // Requests are answered one at a time; the chain is awaited below so no settlement outlives the trial.
    let chain: Promise<void> = Promise.resolve();
    const result = await new Promise<IWorkerResult | undefined>((done) => {
      let finished = false;
      const finish = (value: IWorkerResult | undefined): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(value);
      };
      const timer = setTimeout(() => {
        noteDiagnostic('hard deadline reached; worker stopped');
        worker.kill();
        finish(undefined);
      }, deadlineMs + KILL_GRACE_MS);
      readBoundedLines(
        worker.stdout,
        stdoutLineLimit,
        (line) => {
          const message = parseWorkerLine(line);
          if (message === undefined) {
            noteDiagnostic(line);
          } else if (message.kind === 'result') {
            finish(message);
          } else {
            chain = chain
              .then(async () => {
                const answer = await relay.handle(message);
                if (!finished) worker.stdin.write(encodeHostLine(answer));
              })
              .catch((error: unknown) => noteDiagnostic(`relay failure: ${String(error)}`));
          }
        },
        () => {
          // A worker that writes past the bound is not speaking the protocol: stop it.
          noteDiagnostic('worker output line exceeded the bound; worker stopped');
          worker.kill();
          finish(undefined);
        },
      );
      readBoundedLines(worker.stderr, STDERR_LINE_LIMIT, noteDiagnostic, () =>
        noteDiagnostic('worker diagnostic line exceeded the bound; dropped'),
      );
      // Output already written may still be queued when the exit is reported.
      void worker.exited.then(() => setTimeout(() => finish(undefined), 100));
      worker.stdin.write(encodeHostLine(init));
    });
    // The result is in; whatever the worker still runs is stopped before the tree is observed.
    worker.kill();
    await Promise.race([
      worker.exited,
      new Promise((wait) => setTimeout(wait, KILL_GRACE_MS).unref()),
    ]);

    // A request still in flight (an upstream attempt or a settlement) is bounded; its stop reason and
    // log entry must be final before the record is taken.
    await chain;

    const observation = await spec.verify(spec.task, tree);
    const measures = measureTrial(
      relay.log,
      result?.delegation,
      Date.now() - started,
      result?.roundtable,
    );
    // Written once, before scoring: the observation and what the trial spent, side by side.
    if (spec.evidenceFile !== undefined) {
      writeObservationOnce(spec.evidenceFile, { ...observation, measures });
    }
    const report: ITrialReport = {
      completed: result?.completed === true,
      interrupted: result?.interrupted === true,
      toolCalls: result?.toolCalls ?? 0,
      capReached: relay.capReached(),
      stopped: relay.stopReason() !== undefined,
      ...(delegation === undefined
        ? {}
        : {
            childCalls: relay.log.filter(
              (entry) =>
                entry.upstreamAttempts === 1 &&
                entry.role !== undefined &&
                CHILD_ROLES.includes(entry.role),
            ).length,
          }),
    };
    record = {
      taskId: spec.task.id,
      report,
      score: scoreTrial(report, observation),
      observation,
      result,
      relayLog: [...relay.log],
      upstreamAttempts: relay.upstreamAttempts(),
      capReached: relay.capReached(),
      measures,
      ...(relay.stopReason() === undefined ? {} : { stopReason: relay.stopReason() as string }),
      elapsedMs: Date.now() - started,
      diagnostics,
    };
  } finally {
    try {
      rmSync(trialDir, { recursive: true, force: true });
    } catch (error) {
      cleanupError = error instanceof Error ? error.message : String(error);
    }
  }
  return cleanupError === undefined ? record : { ...record, cleanupError };
}
