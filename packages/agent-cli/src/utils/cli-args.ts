/**
 * CLI argument parsing and validation.
 * Pure functions — throw on invalid input, no process.* side effects.
 */

import { parseArgs } from 'node:util';
import { parseDesktopComputerUse, type IDesktopSelection } from '../desktop-computer-use.js';

import {
  OUTPUT_FORMATS,
  parseFallbackModelList,
  parseModelEffort,
  type TOutputFormat,
  type TEffortSelection,
} from '@robota-sdk/agent-framework';

import type { TPermissionMode } from '@robota-sdk/agent-core';

// The output-format vocabulary is owned by the headless transport; re-exported here so
// existing CLI imports keep working without a second declaration of the same union.
export type { TOutputFormat };

const VALID_MODES: TPermissionMode[] = [
  'plan',
  'default',
  'acceptEdits',
  'bypassPermissions',
  'auto',
];

const VALID_OUTPUT_FORMATS = OUTPUT_FORMATS;

export interface IParsedCliArgs {
  positional: string[];
  /**
   * The positionals came after `--`, so they are text (a prompt), never a subcommand:
   * `the product -p -- init` asks the model about "init" instead of running `the product init`.
   */
  literalPositionals?: true;
  help: boolean;
  printMode: boolean;
  /** Run the headless runtime host (serve the WS, no ink) — the backend apps/agent-app spawns. */
  serve: boolean;
  /** Native desktop session, with no daemon or alternate listener. */
  computerUse?: IDesktopSelection;
  /** Internal opt-in identity for one detached, supervisor-owned runtime. */
  supervisedSessionId?: string;
  /** Supervised child only: read the external-event grants its launcher handed over. */
  supervisedExternalEventGrants?: boolean;
  /** Supervised child only: read the WebSocket transport token from the pipe its launcher inherited it on. */
  supervisedTransportTokenFd?: boolean;
  /** Supervised child only: this secure runtime answers the pair its spawner inherited it on (descriptor 4). */
  supervisedSpawnerPair?: boolean;
  /** Supervised child only: this runtime is its workspace's daemon and hands its WS URL to its owner. */
  daemon?: boolean;
  /** TUI only: files, each one external-event grant verified by access token. */
  externalEventGrantFiles?: string[];
  /** The loopback port the external-event endpoint listens on, behind the owner's proxy. */
  externalEventPort?: number;
  /** Proxy addresses whose `X-Forwarded-For` the external-event endpoint believes. */
  externalEventTrustedProxies?: string[];
  /** Selecting HTTP also requires an exclusive owner-only token file. */
  mcpHttpTokenFile?: string;
  /** The loopback HTTP port: `mcp serve` HTTP mode, or the agent HTTP API of `--serve`. */
  httpPort?: number;
  /** With `--serve`, the loopback port of the read-only observer listener. */
  observerPort?: number;
  /** `the product mcp serve` remote resource-server settings; a non-loopback bind requires them. */
  mcpHttpHost?: string;
  mcpHttpPublicUrl?: string;
  mcpOauthIssuer?: string;
  mcpOauthScopes?: string[];
  mcpOauthAllowedSubjects?: string[];
  mcpTrustedProxies?: string[];
  /** With `mcp serve`, put permission and ask prompts to the calling client through MCP elicitation. */
  mcpAskClient?: boolean;
  /** With `--serve --open`, also serve the CLI's web monitor SPA over localhost and open it. */
  open: boolean;
  continueMode: boolean;
  resumeId: string | undefined;
  language: string | undefined;
  permissionMode: TPermissionMode | undefined;
  maxTurns: number | undefined;
  /** Autonomous objective to pursue headlessly (--goal). */
  goal: string | undefined;
  /** Per-goal turn budget (--goal-max-iterations). */
  goalMaxIterations: number | undefined;
  /** Commands the host runs before the goal may end satisfied (--goal-check, repeated). */
  goalChecks?: readonly string[];
  /** Go on with the resumed session's unfinished goal (--goal-continue). */
  goalContinue?: boolean;
  /** Publish the verified commit as a pull request into this branch (--goal-pr). */
  goalPr?: string;
  forkSession: boolean;
  /** This run is the target of a `/cd` from this directory (internal flag). */
  movedFrom?: string;
  sessionName: string | undefined;
  outputFormat: TOutputFormat | undefined;
  format: string | undefined;
  summary: string | undefined;
  source: string | undefined;
  systemPrompt: string | undefined;
  appendSystemPrompt: string | undefined;
  taskFile: string | undefined;
  version: boolean;
  reset: boolean;
  bare: boolean;
  /** Start with every customization off: instructions, skills, commands, agents, plugins, hooks, MCP. */
  safeMode: boolean;
  allowedTools: string | undefined;
  deniedTools: string | undefined;
  model: string | undefined;
  /** Models to move a turn to when the primary is overloaded; replaces the settings' chain. */
  fallbackModel?: string[];
  /** Requested model-effort level; `auto` follows the selected model default. */
  effort?: TEffortSelection;
  /** The advisor for this run (`<profile>`, `<profile>:<model>` or `off`); wins over the saved one. */
  advisor?: string;
  preset: string | undefined;
  /** Provider-neutral output-style id; resolved against the startup style registry. */
  outputStyle?: string;
  noSessionPersistence: boolean;
  jsonSchema: string | undefined;
  configure: boolean;
  configureProvider: string | undefined;
  provider: string | undefined;
  /** Replay a recorded session log instead of calling a model (offline/deterministic). */
  sessionLog: string | undefined;
  providerType: string | undefined;
  baseURL: string | undefined;
  apiKey: string | undefined;
  apiKeyEnv: string | undefined;
  setCurrent: boolean;
  settingsScope: string | undefined;
  checkUpdate: boolean;
  disableUpdateCheck: boolean;
  dryRun: boolean;
  yes: boolean;
  /**
   * Tri-state memory enablement override — `true` (`--memory`), `false`
   * (`--no-memory`), or `undefined` (neither given, defer to settings/env). `--no-memory` wins if both.
   */
  memory: boolean | undefined;
  /** `--memory-autosave` flips the capture policy to `auto_save`. */
  memoryAutoSave: boolean;
  /**
   * Tri-state screen-reader override — `true` (`--screen-reader`), `false`
   * (`--no-screen-reader`), or `undefined` (neither given, defer to env/settings). `--no-screen-reader`
   * wins if both. Unlike memory, the FLAG is the top tier: see `startup/screen-reader-enablement.ts`.
   */
  screenReader: boolean | undefined;
  /**
   * Tri-state reduced-motion override — `true` (`--reduced-motion`), `false`
   * (`--no-reduced-motion`), or `undefined` (neither given, defer to env/settings).
   * `--no-reduced-motion` wins if both. The FLAG is the top tier, like the screen-reader pair.
   */
  reducedMotion: boolean | undefined;
}

// The help catalogue is its own module; re-exported so every import site is unchanged.
export { printHelp } from './cli-help.js';

/** Split a comma-separated tool list into trimmed, non-empty names. */
export function parseToolList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const tools = value
    .split(',')
    .map((tool) => tool.trim())
    .filter((tool) => tool.length > 0);
  return tools.length > 0 ? tools : undefined;
}

/** Validate and return a TOutputFormat from a raw CLI string, or throw on error. */
export function parseOutputFormat(raw: string | undefined): TOutputFormat | undefined {
  if (raw === undefined) return undefined;
  if (!(VALID_OUTPUT_FORMATS as readonly string[]).includes(raw)) {
    throw new Error(`Invalid --output-format "${raw}". Valid: ${VALID_OUTPUT_FORMATS.join(' | ')}`);
  }
  return raw as TOutputFormat;
}

/** Validate and return a TPermissionMode from a raw CLI string, or throw on error. */
export function parsePermissionMode(raw: string | undefined): TPermissionMode | undefined {
  if (raw === undefined) return undefined;
  if (!VALID_MODES.includes(raw as TPermissionMode)) {
    throw new Error(`Invalid --permission-mode "${raw}". Valid: ${VALID_MODES.join(' | ')}`);
  }
  return raw as TPermissionMode;
}

/**
 * Validate and return a positive whole number from a raw CLI string, or throw on error.
 * The error names the option that was given. Only plain digits are accepted, so `1.5`, `1e3`
 * and `3x` are refused rather than cut to a number.
 */
export function parseMaxTurns(
  raw: string | undefined,
  option: 'max-turns' | 'goal-max-iterations' = 'max-turns',
): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!/^[0-9]+$/u.test(raw) || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`Invalid --${option} "${raw}". Must be a positive integer.`);
  }
  return n;
}

const PARSE_ARGS_CONFIG = {
  allowPositionals: true,
  options: {
    help: { type: 'boolean', short: 'h', default: false },
    p: { type: 'boolean', short: 'p', default: false },
    continue: { type: 'boolean', short: 'c', default: false },
    resume: { type: 'string', short: 'r' },
    language: { type: 'string' },
    'permission-mode': { type: 'string' },
    'max-turns': { type: 'string' },
    goal: { type: 'string' },
    'goal-max-iterations': { type: 'string' },
    'goal-check': { type: 'string', multiple: true },
    'goal-continue': { type: 'boolean', default: false },
    'goal-pr': { type: 'string' },
    'fork-session': { type: 'boolean', default: false },
    // Set only by `/cd` when it starts the session in the target directory; not in help.
    'moved-from': { type: 'string' },
    'restricted-workspace': { type: 'boolean', default: false },
    'safe-mode': { type: 'boolean', default: false },
    serve: { type: 'boolean', default: false },
    'supervised-session-id': { type: 'string' },
    'supervised-external-event-grants': { type: 'boolean' },
    'supervised-transport-token-fd': { type: 'boolean' },
    'desktop-computer-use': { type: 'string' },
    'supervised-spawner-pair': { type: 'boolean' },
    'supervised-forwarded-environment': { type: 'boolean' },
    daemon: { type: 'boolean' },
    'external-event-grant': { type: 'string', multiple: true },
    'external-event-port': { type: 'string' },
    'external-event-trusted-proxy': { type: 'string', multiple: true },
    'http-token-file': { type: 'string' },
    'http-port': { type: 'string' },
    'observer-port': { type: 'string' },
    'http-host': { type: 'string' },
    'http-public-url': { type: 'string' },
    'oauth-issuer': { type: 'string' },
    'oauth-scopes': { type: 'string' },
    'oauth-allowed-subjects': { type: 'string' },
    'trusted-proxy': { type: 'string', multiple: true },
    'ask-client': { type: 'boolean', default: false },
    // Retired: parsed only so it is refused with a reason instead of as an unknown flag.
    'external-event-allow': { type: 'string', multiple: true },
    open: { type: 'boolean', default: false },
    name: { type: 'string', short: 'n' },
    'output-format': { type: 'string' },
    format: { type: 'string' },
    summary: { type: 'string' },
    source: { type: 'string' },
    'system-prompt': { type: 'string' },
    'append-system-prompt': { type: 'string' },
    'task-file': { type: 'string' },
    version: { type: 'boolean', default: false },
    reset: { type: 'boolean', default: false },
    bare: { type: 'boolean', default: false },
    'allowed-tools': { type: 'string' },
    'denied-tools': { type: 'string' },
    model: { type: 'string' },
    'fallback-model': { type: 'string' },
    effort: { type: 'string' },
    advisor: { type: 'string' },
    preset: { type: 'string' },
    'output-style': { type: 'string' },
    'no-session-persistence': { type: 'boolean', default: false },
    'json-schema': { type: 'string' },
    configure: { type: 'boolean', default: false },
    'configure-provider': { type: 'string' },
    provider: { type: 'string' },
    'session-log': { type: 'string' },
    type: { type: 'string' },
    'base-url': { type: 'string' },
    'api-key': { type: 'string' },
    'api-key-env': { type: 'string' },
    'set-current': { type: 'boolean', default: false },
    'settings-scope': { type: 'string' },
    'check-update': { type: 'boolean', default: false },
    'disable-update-check': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    yes: { type: 'boolean', short: 'y', default: false },
    // No `default` so absence is distinguishable (tri-state override).
    memory: { type: 'boolean' },
    'no-memory': { type: 'boolean' },
    'memory-autosave': { type: 'boolean' },
    // Same tri-state shape — absence must stay distinguishable from an explicit `false`.
    'screen-reader': { type: 'boolean' },
    'no-screen-reader': { type: 'boolean' },
    // The same tri-state shape again. `--no-reduced-motion` exists so a run can
    // override a PERSISTED `reducedMotion: true` for once, which a bare `--reduced-motion` cannot.
    'reduced-motion': { type: 'boolean' },
    'no-reduced-motion': { type: 'boolean' },
  },
} as const;

/** Read the mode even when validation of another argument will fail. A value or literal prompt is never a flag. */
export function hasServeOption(argv: readonly string[]): boolean {
  if (!argv.includes('--serve')) return false;
  return parseArgs({ ...PARSE_ARGS_CONFIG, args: [...argv], strict: false }).values.serve === true;
}

/** Every long option name the parser accepts — `--help` is checked against it. */
export const CLI_OPTION_NAMES: readonly string[] = Object.keys(PARSE_ARGS_CONFIG.options);

type TParsedArgValues = ReturnType<typeof parseArgs<typeof PARSE_ARGS_CONFIG>>['values'];

/**
 * Resolve the memory flags apart from `mapParsedValues`.
 * `--memory`/`--no-memory` is tri-state (`--no-memory` wins if both); `--memory-autosave` is a plain flag.
 */
function resolveMemoryArgs(
  values: TParsedArgValues,
): Pick<IParsedCliArgs, 'memory' | 'memoryAutoSave'> {
  const memory =
    values['no-memory'] === true ? false : values['memory'] === true ? true : undefined;
  return { memory, memoryAutoSave: values['memory-autosave'] ?? false };
}

/**
 * `--screen-reader` / `--no-screen-reader` is the same tri-state shape as the memory pair —
 * `--no-screen-reader` wins if both are given, and absence stays `undefined` so the enablement
 * resolver can tell "no opinion" from "explicitly off".
 */
function resolveScreenReaderArgs(values: TParsedArgValues): Pick<IParsedCliArgs, 'screenReader'> {
  const screenReader =
    values['no-screen-reader'] === true
      ? false
      : values['screen-reader'] === true
        ? true
        : undefined;
  return { screenReader };
}

/**
 * `--reduced-motion` / `--no-reduced-motion`, tri-state like the pair above —
 * `--no-reduced-motion` wins if both are given, and absence stays `undefined` so the resolver can
 * tell "no opinion" from "explicitly animate".
 */
function resolveReducedMotionArgs(values: TParsedArgValues): Pick<IParsedCliArgs, 'reducedMotion'> {
  const reducedMotion =
    values['no-reduced-motion'] === true
      ? false
      : values['reduced-motion'] === true
        ? true
        : undefined;
  return { reducedMotion };
}

function parseEventPort(raw: string): number {
  const port = Number(raw);
  if (!/^[0-9]+$/u.test(raw) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('--external-event-port must be an integer in 1..65535');
  }
  return port;
}

/**
 * The command word the router leaves to its own direct dispatch after every other command, so it is
 * in no help listing: the dispatch and the process-surface classifier read it from here.
 */
export const USER_LOCAL_COMMAND_WORD = 'user-local';

/** The subcommand the positionals name, or `undefined` when they are text after `--`. */
export function subcommandWord(
  args: Pick<IParsedCliArgs, 'positional' | 'literalPositionals'>,
): string | undefined {
  return args.literalPositionals === true ? undefined : args.positional[0];
}

/** True when the first positional comes after the `--` that ends the options. */
function positionalsAreLiteral(argv: readonly string[]): boolean {
  const { tokens } = parseArgs({ ...PARSE_ARGS_CONFIG, args: [...argv], tokens: true });
  const terminator = tokens.find((token) => token.kind === 'option-terminator');
  const firstPositional = tokens.find((token) => token.kind === 'positional');
  return (
    terminator !== undefined &&
    firstPositional !== undefined &&
    firstPositional.index > terminator.index
  );
}

/** Not `Number` alone: an empty value would read as port 0, which asks for a free port. */
function listenPort(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  return raw.trim() === '' ? Number.NaN : Number(raw);
}

function mapParsedValues(
  values: TParsedArgValues,
  positionals: string[],
  literalPositionals: boolean,
): Omit<IParsedCliArgs, 'memory' | 'memoryAutoSave' | 'screenReader' | 'reducedMotion'> {
  return {
    positional: positionals,
    ...(literalPositionals ? { literalPositionals: true as const } : {}),
    help: values['help'] ?? false,
    // Going on with a goal is a headless run like the one that started it.
    printMode: values['p'] === true || values['goal-continue'] === true,
    serve: values['serve'] ?? false,
    supervisedSessionId: values['supervised-session-id'],
    ...(values['supervised-external-event-grants'] === true
      ? { supervisedExternalEventGrants: true }
      : {}),
    ...(values['supervised-transport-token-fd'] === true
      ? { supervisedTransportTokenFd: true }
      : {}),
    ...(values['supervised-spawner-pair'] === true ? { supervisedSpawnerPair: true } : {}),
    ...(values['daemon'] === true ? { daemon: true } : {}),
    externalEventGrantFiles: values['external-event-grant'] ?? [],
    ...(values['external-event-port'] !== undefined
      ? { externalEventPort: parseEventPort(values['external-event-port']) }
      : {}),
    ...(values['external-event-trusted-proxy'] !== undefined
      ? { externalEventTrustedProxies: values['external-event-trusted-proxy'] }
      : {}),
    mcpHttpTokenFile: values['http-token-file'],
    httpPort: listenPort(values['http-port']),
    observerPort: listenPort(values['observer-port']),
    mcpHttpHost: values['http-host'],
    mcpHttpPublicUrl: values['http-public-url'],
    mcpOauthIssuer: values['oauth-issuer'],
    mcpOauthScopes: parseToolList(values['oauth-scopes']),
    mcpOauthAllowedSubjects: parseToolList(values['oauth-allowed-subjects']),
    mcpTrustedProxies: values['trusted-proxy'],
    mcpAskClient: values['ask-client'] ?? false,
    open: values['open'] ?? false,
    continueMode: values['continue'] ?? false,
    resumeId: values['resume'],
    language: values['language'],
    permissionMode: parsePermissionMode(values['permission-mode']),
    maxTurns: parseMaxTurns(values['max-turns']),
    goal: values['goal'],
    goalMaxIterations: parseMaxTurns(values['goal-max-iterations'], 'goal-max-iterations'),
    ...(values['goal-check'] !== undefined ? { goalChecks: values['goal-check'] } : {}),
    ...(values['goal-continue'] === true ? { goalContinue: true } : {}),
    ...(values['goal-pr'] !== undefined ? { goalPr: values['goal-pr'] } : {}),
    forkSession: values['fork-session'] ?? false,
    movedFrom: values['moved-from'],
    sessionName: values['name'],
    outputFormat: parseOutputFormat(values['output-format']),
    format: values['format'],
    summary: values['summary'],
    source: values['source'],
    systemPrompt: values['system-prompt'],
    appendSystemPrompt: values['append-system-prompt'],
    taskFile: values['task-file'],
    version: values['version'] ?? false,
    reset: values['reset'] ?? false,
    bare: values['bare'] ?? false,
    safeMode: values['safe-mode'] ?? false,
    allowedTools: values['allowed-tools'],
    deniedTools: values['denied-tools'],
    model: values['model'],
    ...(values['fallback-model'] !== undefined && {
      fallbackModel: parseFallbackModelList(values['fallback-model']),
    }),
    effort: parseModelEffort(values['effort']),
    advisor: values['advisor'],
    preset: values['preset'],
    outputStyle: values['output-style'],
    noSessionPersistence: values['no-session-persistence'] ?? false,
    jsonSchema: values['json-schema'],
    configure: values['configure'] ?? false,
    configureProvider: values['configure-provider'],
    provider: values['provider'],
    sessionLog: values['session-log'],
    providerType: values['type'],
    baseURL: values['base-url'],
    apiKey: values['api-key'],
    apiKeyEnv: values['api-key-env'],
    setCurrent: values['set-current'] ?? false,
    settingsScope: values['settings-scope'],
    checkUpdate: values['check-update'] ?? false,
    disableUpdateCheck: values['disable-update-check'] ?? false,
    dryRun: values['dry-run'] ?? false,
    yes: values['yes'] ?? false,
  };
}

/** The goal flags that only mean something beside another one. */
function assertGoalArgs(args: IParsedCliArgs): void {
  // `--goal=` is no goal at all, which a caller that always passes the flag relies on.
  if (args.goal && args.goal.trim() === '') throw new Error('--goal needs an objective');
  if (args.goalChecks !== undefined && !args.goal) {
    throw new Error(
      '--goal-check needs --goal with an objective; a continued goal keeps the checks it was given',
    );
  }
  if (args.goalChecks?.some((command) => command.trim() === '')) {
    throw new Error('--goal-check needs a command');
  }
  if (args.goalContinue === true) {
    if (args.goal || args.positional.length > 0) {
      throw new Error(
        '--goal-continue takes no goal or prompt: it goes on with the one in the session',
      );
    }
    if (!args.continueMode && args.resumeId === undefined) {
      throw new Error('--goal-continue needs the session: --resume <id|name> or --continue');
    }
    if (args.forkSession) {
      throw new Error('--goal-continue cannot fork: a goal stays with the session it was given to');
    }
    if (args.goalMaxIterations !== undefined) {
      throw new Error(
        '--goal-continue keeps the turn budget of the goal; give --goal again to set another',
      );
    }
  }
  if (args.goalPr !== undefined) {
    if (args.goalPr.trim() === '' || args.goalPr.startsWith('-')) {
      throw new Error('--goal-pr needs the branch the pull request is to be merged into');
    }
    if (args.goalChecks === undefined && args.goalContinue !== true) {
      throw new Error(
        '--goal-pr publishes verified work only: name what verifies it with --goal-check',
      );
    }
  }
}

export function parseCliArgs(argv = process.argv.slice(2)): IParsedCliArgs {
  const { values, positionals } = parseArgs({ ...PARSE_ARGS_CONFIG, args: argv });
  if (values['external-event-allow'] !== undefined) {
    throw new Error(
      '--external-event-allow was retired: a sender name does not prove who sent an event. ' +
        'External events are admitted only by a grant whose access token the session verifies ' +
        '(--external-event-grant <file>).',
    );
  }
  const args: IParsedCliArgs = {
    ...mapParsedValues(values, positionals, positionalsAreLiteral(argv)),
    ...(values['desktop-computer-use'] === undefined ? {} : {
      computerUse: parseDesktopComputerUse(argv, values['desktop-computer-use']),
    }),
    ...resolveMemoryArgs(values),
    ...resolveScreenReaderArgs(values),
    ...resolveReducedMotionArgs(values),
  };
  assertGoalArgs(args);
  if (
    args.httpPort !== undefined &&
    (!Number.isInteger(args.httpPort) || args.httpPort < 0 || args.httpPort > 65535)
  ) {
    throw new Error('--http-port must be an integer in 0..65535');
  }
  if (
    args.observerPort !== undefined &&
    (!Number.isInteger(args.observerPort) || args.observerPort < 0 || args.observerPort > 65535)
  ) {
    throw new Error('--observer-port must be an integer in 0..65535');
  }
  if (
    values['supervised-forwarded-environment'] === true &&
    values['supervised-spawner-pair'] !== true
  ) {
    throw new Error('--supervised-forwarded-environment requires a spawner pair');
  }
  if (args.supervisedSessionId !== undefined) {
    if (
      !args.serve ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        args.supervisedSessionId,
      )
    ) {
      throw new Error('--supervised-session-id requires --serve and a valid generated UUID');
    }
  }
  if (args.supervisedExternalEventGrants === true && args.supervisedSessionId === undefined) {
    throw new Error('--supervised-external-event-grants is set only by a supervised launch');
  }
  if (args.supervisedTransportTokenFd === true && args.supervisedSessionId === undefined) {
    throw new Error('--supervised-transport-token-fd is set only by a supervised launch');
  }
  if (args.supervisedSpawnerPair === true && args.supervisedSessionId === undefined) {
    throw new Error('--supervised-spawner-pair is set only by a supervised launch');
  }
  if (args.supervisedSpawnerPair === true && args.supervisedTransportTokenFd === true) {
    throw new Error(
      '--supervised-spawner-pair and --supervised-transport-token-fd are exclusive: a secure runtime takes no WebSocket token.',
    );
  }
  if (args.daemon === true && args.supervisedSessionId === undefined) {
    throw new Error('--daemon is set only by a supervised launch; start one with `daemon start`');
  }
  if ((args.externalEventGrantFiles?.length ?? 0) > 0) {
    if (
      args.printMode ||
      args.goal !== undefined ||
      args.serve ||
      args.reset ||
      args.configure ||
      args.configureProvider !== undefined ||
      args.version ||
      args.checkUpdate ||
      args.help ||
      ['mcp', 'acp', 'eval', 'session', USER_LOCAL_COMMAND_WORD].includes(
        subcommandWord(args) ?? '',
      )
    ) {
      throw new Error(
        '--external-event-grant is available only in the interactive TUI; ' +
          'a background session takes it on `session start --background`',
      );
    }
    if (args.permissionMode === 'bypassPermissions') {
      throw new Error('--external-event-grant cannot run with bypassPermissions');
    }
  }
  const hasGrants =
    (args.externalEventGrantFiles?.length ?? 0) > 0 || args.supervisedExternalEventGrants === true;
  if (
    !hasGrants &&
    (args.externalEventPort !== undefined || args.externalEventTrustedProxies !== undefined)
  ) {
    throw new Error(
      '--external-event-port and --external-event-trusted-proxy go only with external event grants',
    );
  }
  // A supervised launch may leave the port to the runtime, which reports the one it is bound to.
  if ((args.externalEventGrantFiles?.length ?? 0) > 0 && args.externalEventPort === undefined) {
    throw new Error(
      "--external-event-grant needs --external-event-port: the loopback port the owner's proxy forwards to",
    );
  }
  if (args.printMode) {
    if (args.resumeId === '') {
      throw new Error(
        'Print mode requires an explicit session id: -r <id|name> (the interactive session picker is TUI-only)',
      );
    }
    if (args.noSessionPersistence && (args.continueMode || args.resumeId !== undefined)) {
      throw new Error(
        '--no-session-persistence conflicts with -c/-r (resume needs the session store)',
      );
    }
  }
  if (args.dryRun) {
    if (args.permissionMode !== undefined && args.permissionMode !== 'plan') {
      throw new Error(
        `--dry-run is an alias for --permission-mode plan and conflicts with --permission-mode ${args.permissionMode}`,
      );
    }
    return { ...args, permissionMode: 'plan' };
  }
  return args;
}

/** Flags a `/cd` never carries into the target session: what to resume, and what to run. */
const WORKSPACE_MOVE_DROPPED_OPTIONS = new Set([
  'continue',
  'resume',
  'fork-session',
  'moved-from',
  'restricted-workspace',
  // What this run was asked to do, not how: a move carries no prompt, task or replay input — and a
  // path value would be re-read against the target directory. `--name` would rename the copy.
  'name',
  'task-file',
  'session-log',
  'p',
  'goal',
  'goal-max-iterations',
  'goal-check',
  'goal-continue',
  'goal-pr',
]);

/** Flags a continued goal run does not repeat: what the goal itself keeps, and which session it is. */
const GOAL_CONTINUATION_DROPPED_OPTIONS = new Set([
  'continue',
  'resume',
  'fork-session',
  'name',
  'session-log',
  'p',
  'goal',
  'goal-max-iterations',
  'goal-check',
  'goal-continue',
  // Shown to the person, so never a secret.
  'api-key',
]);

/** The arguments that go on with this run's goal under this run's own flags, its publishing included. */
export function continueGoalArgv(argv: readonly string[], sessionId: string): string[] {
  return [
    '--resume',
    sessionId,
    '--goal-continue',
    ...ownFlags(argv, GOAL_CONTINUATION_DROPPED_OPTIONS),
  ];
}

/** The flags of `argv` that are not dropped, each in one argument, without positional input. */
function ownFlags(argv: readonly string[], dropped: ReadonlySet<string>): string[] {
  const { tokens } = parseArgs({ ...PARSE_ARGS_CONFIG, args: [...argv], tokens: true });
  const kept: string[] = [];
  for (const token of tokens) {
    if (token.kind === 'positional' || token.kind === 'option-terminator') continue;
    if (dropped.has(token.name)) continue;
    // Inline form: a value that begins with `-` would otherwise read as a flag in the target run.
    kept.push(token.value === undefined ? `--${token.name}` : `--${token.name}=${token.value}`);
  }
  return kept;
}

/**
 * The argv for the session a `/cd` starts: this run's own flags — provider, model,
 * permission mode, preset… — minus resume/prompt selection and positional input, plus the resume of
 * the copied conversation. Tokenised with the same parser config, so a flag's value is never
 * mistaken for a positional or dropped with it.
 */
export function buildWorkspaceMoveArgv(
  argv: readonly string[],
  move: { readonly resumeId: string; readonly movedFrom: string; readonly restricted: boolean },
): string[] {
  return [
    ...ownFlags(argv, WORKSPACE_MOVE_DROPPED_OPTIONS),
    '--resume',
    move.resumeId,
    '--moved-from',
    move.movedFrom,
    ...(move.restricted ? ['--restricted-workspace'] : []),
  ];
}
