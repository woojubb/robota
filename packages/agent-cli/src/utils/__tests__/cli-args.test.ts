import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  continueGoalArgv,
  parsePermissionMode,
  parseMaxTurns,
  parseOutputFormat,
  parseCliArgs,
  parseToolList,
  printHelp,
} from '../cli-args.js';

describe('parsePermissionMode', () => {
  it('returns undefined for undefined input', () => {
    expect(parsePermissionMode(undefined)).toBeUndefined();
  });

  it('returns valid modes', () => {
    expect(parsePermissionMode('plan')).toBe('plan');
    expect(parsePermissionMode('default')).toBe('default');
    expect(parsePermissionMode('acceptEdits')).toBe('acceptEdits');
    expect(parsePermissionMode('bypassPermissions')).toBe('bypassPermissions');
  });
});

describe('parseOutputFormat', () => {
  it('returns undefined for undefined input', () => {
    expect(parseOutputFormat(undefined)).toBeUndefined();
  });

  it('returns valid output formats', () => {
    expect(parseOutputFormat('text')).toBe('text');
    expect(parseOutputFormat('json')).toBe('json');
    expect(parseOutputFormat('stream-json')).toBe('stream-json');
  });

  it('throws for invalid format', () => {
    expect(() => parseOutputFormat('xml')).toThrow(
      'Invalid --output-format "xml". Valid: text | json | stream-json',
    );
  });
});

describe('parseMaxTurns', () => {
  it('returns undefined for undefined input', () => {
    expect(parseMaxTurns(undefined)).toBeUndefined();
  });

  it('parses valid positive integer', () => {
    expect(parseMaxTurns('5')).toBe(5);
    expect(parseMaxTurns('100')).toBe(100);
  });

  it('parses string with leading zeros', () => {
    expect(parseMaxTurns('05')).toBe(5);
  });

  it.each(['0', '-3', '1.5', '1e3', '3x', 'abc', ''])('refuses %j and names --max-turns', (raw) => {
    expect(() => parseMaxTurns(raw)).toThrow(`Invalid --max-turns "${raw}". Must be a positive integer.`);
  });

  it.each(['0', '-3', '1.5', '1e3', '3x', 'abc', ''])(
    'refuses %j and names --goal-max-iterations',
    (raw) => {
      expect(() => parseMaxTurns(raw, 'goal-max-iterations')).toThrow(
        `Invalid --goal-max-iterations "${raw}". Must be a positive integer.`,
      );
    },
  );
});

describe('count options on the command line', () => {
  it.each([
    ['--max-turns', 'maxTurns'],
    ['--goal-max-iterations', 'goalMaxIterations'],
  ])('%s accepts a valid positive whole number', (flag, field) => {
    expect(parseCliArgs([flag, '1000'])).toMatchObject({ [field]: 1000 });
    expect(parseCliArgs([flag, '05'])).toMatchObject({ [field]: 5 });
  });

  it.each([
    ['0'],
    ['-3'],
    ['1.5'],
    ['1e3'],
    ['3x'],
    ['abc'],
    [''],
  ])('refuses %j for --goal-max-iterations and names that option', (raw) => {
    expect(() => parseCliArgs(['--goal', 'g', `--goal-max-iterations=${raw}`])).toThrow(
      `Invalid --goal-max-iterations "${raw}". Must be a positive integer.`,
    );
  });

  it.each([
    ['0'],
    ['-3'],
    ['1.5'],
    ['1e3'],
    ['3x'],
    ['abc'],
    [''],
  ])('refuses %j for --max-turns and names that option', (raw) => {
    expect(() => parseCliArgs([`--max-turns=${raw}`])).toThrow(
      `Invalid --max-turns "${raw}". Must be a positive integer.`,
    );
  });
});

describe('parseCliArgs', () => {
  it('reads the checks of a goal in order and where its verified commit goes', () => {
    expect(
      parseCliArgs([
        '--goal', 'ship it', '--goal-check', 'pnpm lint', '--goal-check', 'pnpm test',
        '--goal-pr', 'develop',
      ]),
    ).toMatchObject({ goalChecks: ['pnpm lint', 'pnpm test'], goalPr: 'develop' });
  });

  it('goes on with a goal as a headless run of the named session', () => {
    expect(parseCliArgs(['--resume', 'x', '--goal-continue', '--goal-pr', 'develop'])).toMatchObject(
      { printMode: true, goalContinue: true, resumeId: 'x', goalPr: 'develop' },
    );
  });

  it('goes on with a goal under the flags the run had, and without what the goal keeps or a secret', () => {
    const argv = [
      ...['-r', 'old', '--goal', 'g', '--goal-check', 'x', '--goal-pr', 'main', '--name', 'n'],
      ...['--permission-mode', 'acceptEdits', '--allowed-tools', 'Bash', '--api-key', 'sk'],
      '--restricted-workspace',
    ];
    const continued = continueGoalArgv(argv, 'id1');
    expect(continued).toEqual([
      ...['--resume', 'id1', '--goal-continue', '--goal-pr=main'],
      ...['--permission-mode=acceptEdits', '--allowed-tools=Bash', '--restricted-workspace'],
    ]);
    expect(parseCliArgs(continued)).toMatchObject({ goalContinue: true, resumeId: 'id1' });
  });

  it.each([
    [['--goal-check', 'x'], /needs --goal with an objective/],
    [['--goal=', '--goal-check', 'x'], /needs --goal with an objective/],
    [['--goal', 'g', '--goal-check', ' '], /needs a command/],
    [['--goal-continue'], /needs the session/],
    [['-c', '--goal-continue', '--goal', 'g'], /takes no goal or prompt/],
    [['-c', '--goal-continue', 'hello'], /takes no goal or prompt/],
    [['--goal', 'g', '--goal-pr', 'main'], /--goal-check/],
    [['--goal', 'g', '--goal-check', 'x', '--goal-pr', ''], /merged into/],
    [['-p', 'hi', '--goal', ' ', '--goal-check', 'x'], /needs an objective/],
    [['-c', '--goal-continue', '--fork-session'], /cannot fork/],
    [['-c', '--goal-continue', '--goal-max-iterations', '9'], /turn budget/],
  ])('refuses %j', (argv, reason) => {
    expect(() => parseCliArgs(argv)).toThrow(reason);
  });


  it('accepts a bounded supervised session identity only in serve mode', () => {
    const id = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
    expect(parseCliArgs(['--serve', '--supervised-session-id', id]).supervisedSessionId).toBe(id);
    expect(() => parseCliArgs(['--supervised-session-id', id])).toThrow(/serve/i);
    expect(() => parseCliArgs(['--serve', '--supervised-session-id', '../escape'])).toThrow(
      /supervised-session-id/i,
    );
  });
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('refuses the retired sender-string external event grant in every mode', () => {
    for (const argv of [
      ['--external-event-allow', 'chat:alice'],
      ['--external-event-allow', 'chat:alice', '-p', 'hello'],
      ['--external-event-allow', 'chat:alice', '--serve'],
    ]) {
      expect(() => parseCliArgs(argv)).toThrow(
        /--external-event-allow was retired.*access token.*--external-event-grant/,
      );
    }
    expect(parseCliArgs([])).not.toHaveProperty('externalEventAllow');
  });

  it('takes verified external event grant files only for the interactive TUI', () => {
    expect(
      parseCliArgs([
        '--external-event-grant',
        'a.json',
        '--external-event-grant',
        'b.json',
        '--external-event-port',
        '8443',
      ]).externalEventGrantFiles,
    ).toEqual(['a.json', 'b.json']);
    expect(parseCliArgs([]).externalEventGrantFiles).toEqual([]);
    for (const extra of [
      ['-p', 'hello'],
      ['--serve'],
      ['--reset'],
      ['session'],
      ['mcp'],
      ['acp'],
    ]) {
      expect(() => parseCliArgs(['--external-event-grant', 'a.json', ...extra])).toThrow(
        /--external-event-grant is available only in the interactive TUI/,
      );
    }
    expect(() =>
      parseCliArgs(['--external-event-grant', 'a.json', '--permission-mode', 'bypassPermissions']),
    ).toThrow(/bypassPermissions/);
  });

  it('accepts the daemon flag only from a supervised launch', () => {
    const id = '0f6c3a5e-8c1b-4d2a-9f3e-1a2b3c4d5e6f';
    expect(parseCliArgs(['--serve', '--supervised-session-id', id, '--daemon']).daemon).toBe(true);
    expect(parseCliArgs(['--serve', '--supervised-session-id', id]).daemon).toBeUndefined();
    expect(() => parseCliArgs(['--serve', '--daemon'])).toThrow(/--daemon/);
  });

  it('accepts the transport token pipe flag only from a supervised launch, and only as a bare flag', () => {
    const id = '0f6c3a5e-8c1b-4d2a-9f3e-1a2b3c4d5e6f';
    expect(
      parseCliArgs(['--serve', '--supervised-session-id', id, '--supervised-transport-token-fd'])
        .supervisedTransportTokenFd,
    ).toBe(true);
    expect(parseCliArgs(['--serve', '--supervised-session-id', id]).supervisedTransportTokenFd)
      .toBeUndefined();
    expect(() => parseCliArgs(['--serve', '--supervised-transport-token-fd'])).toThrow(
      /--supervised-transport-token-fd is set only by a supervised launch/,
    );
    // A value would put a token on the command line: the flag takes none.
    expect(() =>
      parseCliArgs(['--serve', '--supervised-session-id', id, `--supervised-transport-token-fd=${'a'.repeat(64)}`]),
    ).toThrow();
  });

  it('accepts the spawner pair flag only from a supervised launch, as a bare flag, and not with a token', () => {
    const id = '0f6c3a5e-8c1b-4d2a-9f3e-1a2b3c4d5e6f';
    expect(
      parseCliArgs(['--serve', '--supervised-session-id', id, '--supervised-spawner-pair'])
        .supervisedSpawnerPair,
    ).toBe(true);
    expect(parseCliArgs(['--serve', '--supervised-session-id', id]).supervisedSpawnerPair).toBeUndefined();
    expect(() => parseCliArgs(['--serve', '--supervised-spawner-pair'])).toThrow(
      /--supervised-spawner-pair is set only by a supervised launch/,
    );
    expect(() =>
      parseCliArgs([
        '--serve',
        '--supervised-session-id',
        id,
        '--supervised-spawner-pair',
        '--supervised-transport-token-fd',
      ]),
    ).toThrow(/exclusive/);
    expect(() =>
      parseCliArgs(['--serve', '--supervised-session-id', id, '--supervised-spawner-pair=4']),
    ).toThrow();
  });

  it('accepts the supervised grant handoff flag only from a supervised launch', () => {
    const id = '0f6c3a5e-8c1b-4d2a-9f3e-1a2b3c4d5e6f';
    expect(
      parseCliArgs([
        '--serve',
        '--supervised-session-id',
        id,
        '--supervised-external-event-grants',
        '--external-event-port',
        '8443',
      ]).supervisedExternalEventGrants,
    ).toBe(true);
    expect(() => parseCliArgs(['--serve', '--supervised-external-event-grants'])).toThrow(
      /--supervised-external-event-grants/,
    );
  });

  it('takes the event endpoint port and trusted proxies only with grants, and needs the port from a person', () => {
    const id = '0f6c3a5e-8c1b-4d2a-9f3e-1a2b3c4d5e6f';
    const tui = parseCliArgs([
      '--external-event-grant',
      'a.json',
      '--external-event-port',
      '8443',
      '--external-event-trusted-proxy',
      '127.0.0.1',
      '--external-event-trusted-proxy',
      '::1',
    ]);
    expect(tui.externalEventPort).toBe(8443);
    expect(tui.externalEventTrustedProxies).toEqual(['127.0.0.1', '::1']);
    expect(() => parseCliArgs(['--external-event-grant', 'a.json'])).toThrow(
      /--external-event-grant needs --external-event-port/,
    );
    // A supervised launch may leave the port to the runtime, which reports the one it is bound to.
    expect(
      parseCliArgs([
        '--serve',
        '--supervised-session-id',
        id,
        '--supervised-external-event-grants',
      ]).externalEventPort,
    ).toBeUndefined();
    for (const port of ['0', '65536', '1.5', 'x']) {
      expect(() =>
        parseCliArgs(['--external-event-grant', 'a.json', '--external-event-port', port]),
      ).toThrow(/--external-event-port must be an integer/);
    }
    expect(() => parseCliArgs(['--external-event-port', '8443'])).toThrow(
      /only with external event grants/,
    );
    expect(() => parseCliArgs(['--external-event-trusted-proxy', '127.0.0.1'])).toThrow(
      /only with external event grants/,
    );
  });

  it('parses the effort flag and validates its values', () => {
    expect(parseCliArgs(['--effort', 'xhigh']).effort).toBe('xhigh');
    expect(parseCliArgs(['--effort', 'auto']).effort).toBe('auto');
    expect(() => parseCliArgs(['--effort', 'turbo'])).toThrow('Invalid --effort');
  });

  it('parses --fork-session flag', () => {
    process.argv = ['node', 'cli', '--fork-session'];
    const args = parseCliArgs();
    expect(args.forkSession).toBe(true);
  });

  it('defaults forkSession to false', () => {
    process.argv = ['node', 'cli'];
    const args = parseCliArgs();
    expect(args.forkSession).toBe(false);
  });

  it('parses --name flag', () => {
    process.argv = ['node', 'cli', '--name', 'my-session'];
    const args = parseCliArgs();
    expect(args.sessionName).toBe('my-session');
  });

  it('parses -n short flag', () => {
    process.argv = ['node', 'cli', '-n', 'short-name'];
    const args = parseCliArgs();
    expect(args.sessionName).toBe('short-name');
  });

  it('defaults sessionName to undefined', () => {
    process.argv = ['node', 'cli'];
    const args = parseCliArgs();
    expect(args.sessionName).toBeUndefined();
  });

  it('parses --output-format flag', () => {
    process.argv = ['node', 'cli', '-p', '--output-format', 'json', 'test'];
    const args = parseCliArgs();
    expect(args.outputFormat).toBe('json');
  });

  it('parses --effort and rejects an unknown level', () => {
    expect(parseCliArgs(['--effort', 'xhigh']).effort).toBe('xhigh');
    expect(() => parseCliArgs(['--effort', 'turbo'])).toThrow('Invalid --effort');
  });

  it('parses --output-style flag', () => {
    process.argv = ['node', 'cli', '--output-style', 'concise'];
    const args = parseCliArgs();
    expect(args.outputStyle).toBe('concise');
  });

  it('parses user-local passthrough metadata flags', () => {
    process.argv = [
      'node',
      'cli',
      'user-local',
      'memory',
      'set',
      'view-preference',
      'last-panel',
      'background',
      '--summary',
      'Open the background panel',
      '--source',
      'user-input',
    ];
    const args = parseCliArgs();
    expect(args.summary).toBe('Open the background panel');
    expect(args.source).toBe('user-input');
  });

  it('parses --system-prompt flag', () => {
    process.argv = ['node', 'cli', '-p', '--system-prompt', 'You are helpful', 'test'];
    const args = parseCliArgs();
    expect(args.systemPrompt).toBe('You are helpful');
  });

  it('parses --append-system-prompt flag', () => {
    process.argv = ['node', 'cli', '-p', '--append-system-prompt', 'Focus on tests', 'test'];
    const args = parseCliArgs();
    expect(args.appendSystemPrompt).toBe('Focus on tests');
  });

  it('memory flag is tri-state', () => {
    process.argv = ['node', 'cli', '-p', 'x'];
    expect(parseCliArgs().memory).toBeUndefined();
    process.argv = ['node', 'cli', '-p', '--memory', 'x'];
    expect(parseCliArgs().memory).toBe(true);
    process.argv = ['node', 'cli', '-p', '--no-memory', 'x'];
    expect(parseCliArgs().memory).toBe(false);
    // --no-memory wins over --memory when both are given (explicit opt-out).
    process.argv = ['node', 'cli', '-p', '--memory', '--no-memory', 'x'];
    expect(parseCliArgs().memory).toBe(false);
  });

  it('parses --memory-autosave flag', () => {
    process.argv = ['node', 'cli', '-p', 'x'];
    expect(parseCliArgs().memoryAutoSave).toBe(false);
    process.argv = ['node', 'cli', '-p', '--memory-autosave', 'x'];
    expect(parseCliArgs().memoryAutoSave).toBe(true);
  });

  it('parses --task-file flag', () => {
    process.argv = ['node', 'cli', '-p', '--task-file', 'task.md', 'test'];
    const args = parseCliArgs();
    expect(args.taskFile).toBe('task.md');
  });

  it('defaults outputFormat to undefined', () => {
    process.argv = ['node', 'cli', '-p', 'test'];
    const args = parseCliArgs();
    expect(args.outputFormat).toBeUndefined();
  });

  it('parses provider configuration flags', () => {
    process.argv = [
      'node',
      'cli',
      '--configure-provider',
      'openai',
      '--provider',
      'openai',
      '--type',
      'openai',
      '--base-url',
      'http://localhost:1234/v1',
      '--api-key-env',
      'LM_STUDIO_API_KEY',
      '--set-current',
    ];

    const args = parseCliArgs();

    expect(args.configureProvider).toBe('openai');
    expect(args.provider).toBe('openai');
    expect(args.providerType).toBe('openai');
    expect(args.baseURL).toBe('http://localhost:1234/v1');
    expect(args.apiKeyEnv).toBe('LM_STUDIO_API_KEY');
    expect(args.setCurrent).toBe(true);
  });

  it('parses update-check flags', () => {
    process.argv = ['node', 'cli', '--check-update', '--disable-update-check'];

    const args = parseCliArgs();

    expect(args.checkUpdate).toBe(true);
    expect(args.disableUpdateCheck).toBe(true);
  });
});

describe('new non-interactive flags', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('parses --bare flag', () => {
    process.argv = ['node', 'cli', '--bare'];
    expect(parseCliArgs().bare).toBe(true);
  });

  it('defaults bare to false', () => {
    process.argv = ['node', 'cli'];
    expect(parseCliArgs().bare).toBe(false);
  });

  it('parses --allowed-tools flag', () => {
    process.argv = ['node', 'cli', '--allowed-tools', 'Bash,Read,Write'];
    expect(parseCliArgs().allowedTools).toBe('Bash,Read,Write');
  });

  it('defaults allowedTools to undefined', () => {
    process.argv = ['node', 'cli'];
    expect(parseCliArgs().allowedTools).toBeUndefined();
  });

  it('parses --no-session-persistence flag', () => {
    process.argv = ['node', 'cli', '--no-session-persistence'];
    expect(parseCliArgs().noSessionPersistence).toBe(true);
  });

  it('defaults noSessionPersistence to false', () => {
    process.argv = ['node', 'cli'];
    expect(parseCliArgs().noSessionPersistence).toBe(false);
  });

  it('parses --json-schema flag', () => {
    process.argv = ['node', 'cli', '--json-schema', '{"type":"object"}'];
    expect(parseCliArgs().jsonSchema).toBe('{"type":"object"}');
  });

  it('defaults jsonSchema to undefined', () => {
    process.argv = ['node', 'cli'];
    expect(parseCliArgs().jsonSchema).toBeUndefined();
  });
});

describe('help flag', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('parses --help flag', () => {
    process.argv = ['node', 'cli', '--help'];
    expect(parseCliArgs().help).toBe(true);
  });

  it('parses -h short flag', () => {
    process.argv = ['node', 'cli', '-h'];
    expect(parseCliArgs().help).toBe(true);
  });

  it('defaults help to false', () => {
    process.argv = ['node', 'cli'];
    expect(parseCliArgs().help).toBe(false);
  });

  it('printHelp returns help text string', () => {
    const output = printHelp(createTestProductRuntime());
    expect(output).toContain('--help');
    expect(output).toContain('--version');
    expect(output).toContain('-p');
  });
});

describe('parseToolList', () => {
  it('returns undefined for undefined input', () => {
    expect(parseToolList(undefined)).toBeUndefined();
  });

  it('returns undefined for an empty string', () => {
    expect(parseToolList('')).toBeUndefined();
  });

  it('splits a comma-separated list', () => {
    expect(parseToolList('Read,Bash')).toEqual(['Read', 'Bash']);
  });

  it('trims entries and drops empties', () => {
    expect(parseToolList(' Read , ,Bash ')).toEqual(['Read', 'Bash']);
  });
});

describe('--dry-run permission mode alias', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('maps --dry-run to permissionMode plan', () => {
    process.argv = ['node', 'cli', '--dry-run'];
    const args = parseCliArgs();
    expect(args.dryRun).toBe(true);
    expect(args.permissionMode).toBe('plan');
  });

  it('accepts --dry-run with explicit --permission-mode plan', () => {
    process.argv = ['node', 'cli', '--dry-run', '--permission-mode', 'plan'];
    expect(parseCliArgs().permissionMode).toBe('plan');
  });

  it('throws on --dry-run with a conflicting --permission-mode', () => {
    process.argv = ['node', 'cli', '--dry-run', '--permission-mode', 'acceptEdits'];
    expect(() => parseCliArgs()).toThrow(/--dry-run.*--permission-mode/);
  });
});

describe('print-mode session flag validation', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('throws on print mode with an empty resume id (-r "")', () => {
    process.argv = ['node', 'cli', '-p', 'hi', '-r', ''];
    expect(() => parseCliArgs()).toThrow(/Print mode requires an explicit session id/);
  });

  it('bare -r is a parse error in any mode (parseArgs argument missing)', () => {
    process.argv = ['node', 'cli', '-p', 'hi', '-r'];
    expect(() => parseCliArgs()).toThrow(/argument missing/);
  });

  it('accepts print mode with an explicit -r id', () => {
    process.argv = ['node', 'cli', '-p', 'hi', '-r', 'session_abc'];
    expect(parseCliArgs().resumeId).toBe('session_abc');
  });

  it('accepts an empty -r "" outside print mode (TUI session picker)', () => {
    process.argv = ['node', 'cli', '-r', ''];
    expect(parseCliArgs().resumeId).toBe('');
  });

  it('throws on print mode with -c and --no-session-persistence', () => {
    process.argv = ['node', 'cli', '-p', 'hi', '-c', '--no-session-persistence'];
    expect(() => parseCliArgs()).toThrow(/--no-session-persistence conflicts/);
  });

  it('throws on print mode with -r <id> and --no-session-persistence', () => {
    process.argv = ['node', 'cli', '-p', 'hi', '-r', 'session_abc', '--no-session-persistence'];
    expect(() => parseCliArgs()).toThrow(/--no-session-persistence conflicts/);
  });

  it('accepts --no-session-persistence in print mode without -c/-r', () => {
    process.argv = ['node', 'cli', '-p', 'hi', '--no-session-persistence'];
    expect(parseCliArgs().noSessionPersistence).toBe(true);
  });
});

describe('printHelp flag coverage', () => {
  it('lists --json-schema', () => {
    expect(printHelp(createTestProductRuntime())).toContain('--json-schema');
  });

  it('describes --dry-run as a plan-mode alias', () => {
    expect(printHelp(createTestProductRuntime())).toMatch(
      /--dry-run\s+Alias for --permission-mode plan/,
    );
  });

  it('lists tool filter flags', () => {
    expect(printHelp(createTestProductRuntime())).toContain('--allowed-tools');
    expect(printHelp(createTestProductRuntime())).toContain('--denied-tools');
  });
});
