import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';

const windowSize = 60;
const revisionId = /^[0-9a-f]{40}$/u;
const imageExporter = /^docker\/agent-paas\/export-images\.sh$/u;
const releaseChecks = /^docker\/agent-paas\/verify-releases\.mjs$/u;

// Only these implementation surfaces contribute. A related change is evidence of work,
// never a claim that the proposed outcome was accepted or released.
const scopes = {
  'browser-host': [
    /^apps\/agent-server\/cloudflare\/browser(?:-host)?\./u,
    /^apps\/assistant\/src\/web\/settings\/(?:__tests__\/)?BrowserHost\./u,
    /^docker\/agent-browser\/(?:render|server|sessions)\./u,
    /^docker\/agent-browser-relay\/relay\./u,
  ],
  'failure-replay': [
    /^packages\/agent-provider-replay\/src\//u,
    /^packages\/agent-core\/src\/testing\/(?:__tests__\/)?cassette-provider\./u,
  ],
  rehearsal: [
    /^packages\/agent-platform-robota\/src\/(?:testing\/|__tests__\/testing\.)/u,
    /^packages\/agent-platform-console\/src\/console\/views\/(?:__tests__\/)?rehearsal\./u,
  ],
  'browser-handoff': [
    /^apps\/assistant\/src\/server\/(?:__tests__\/)?remote-browser\./u,
    /^apps\/assistant\/src\/server\/turns\/(?:__tests__\/)?browser\./u,
    /^apps\/assistant\/src\/shared\/(?:__tests__\/)?(?:remote-browser\.|browser-)/u,
    /^apps\/assistant\/src\/web\/(?:connections|thread|ui)\/.*[Bb]rowser/u,
    /^packages\/agent-platform-robota\/src\/.*(?:browser-|agent-run-visual)/u,
    /^apps\/agent-server\/src\/browser-reader\./u,
  ],
  resume: [
    /^packages\/agent-session\/src\/.*(?:resume|recovery|recoverable|managed-|checkpoint|execution-journal|journal-store)/u,
  ],
  'search-capacity': [
    /^packages\/agent-platform\/src\/.*(?:reserved-capacity|admission|settlement|resource-pricing)/u,
    /^apps\/agent-server\/(?:cloudflare\/limits|src\/supply-scenarios)/u,
  ],
  'project-memory': [
    /^apps\/assistant\/src\/server\/memory\//u,
    /^apps\/assistant\/src\/shared\/contract\/(?:__tests__\/)?memory\./u,
  ],
  'compare-solutions': [/^packages\/agent-product\/src\/command\/fork\//u],
  'compare-models': [
    /^packages\/agent-framework\/src\/evals\//u,
    /^packages\/agent-platform-console\/src\/console\/views\/(?:__tests__\/)?compare-models\./u,
  ],
  artifacts: [
    /^apps\/assistant\/src\/(?:web|server)\/artifacts\//u,
    /^apps\/assistant\/src\/shared\/contract\/(?:__tests__\/)?artifacts\./u,
  ],
  'restore-files': [/^packages\/agent-product\/src\/command\/rewind\//u],
  'agent-versions': [
    /^packages\/agent-platform-robota\/src\/(?:__tests__\/)?agent-profile\./u,
    /^packages\/agent-platform-console\/src\/console\/views\/(?:__tests__\/)?agent-versions\./u,
  ],
  'guided-research': [
    /^packages\/agent-platform-robota\/src\/.*(?:web-access|web-tools|agent-run-web|project-web-execution)/u,
    /^apps\/agent-server\/src\/(?:preferred-search|web-(?:page|search))/u,
    /^apps\/assistant\/src\/.*(?:research|citations)/u,
  ],
  'release-checks': [
    /^examples\/capabilities\/agent-eval\/src\//u,
    /^packages\/agent-provider-replay\/src\//u,
    /^packages\/agent-cli\/src\/__tests__\/(?:cli-wire-replay|dev-launcher)/u,
  ],
  approvals: [
    /^packages\/agent-platform-robota\/src\/.*(?:consent|agent-run-mcp|tool-approval)/u,
    /^apps\/assistant\/src\/.*mcp-approval/u,
    /^packages\/agent-platform\/src\/.*(?:run-service|run-worker|tool-approval)/u,
  ],
  workflows: [
    /^packages\/agent-product\/src\/command\/skills\//u,
    /^apps\/assistant\/src\/(?:server|web)\/workflows\//u,
  ],
  'screen-evidence': [
    /^packages\/agent-cli\/src\/goal\/(?:__tests__\/)?goal-screen-evidence\./u,
  ],
  'portable-agents': [
    /^apps\/personal-agent-host\/src\/(?:__tests__\/)?releases\./u,
    imageExporter,
    releaseChecks,
  ],
  briefings: [
    /^apps\/assistant\/src\/(?:server|web|shared\/contract)\/(?:agenda|briefing|share)/u,
  ],
  repair: [
    /^packages\/agent-(?:framework|cli)\/src\/goal\/.*(?:verification|pull-request|repair)/u,
    /^packages\/agent-product\/src\/command\/(?:fork|rewind)\//u,
  ],
  audit: [
    /^packages\/agent-(?:telemetry-otel|session-analytics)\/src\//u,
    /^packages\/agent-platform(?:-robota)?\/src\/.*(?:resource-usage|audit|model-usage)/u,
  ],
};

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 25000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
  });
}

function classify(file) {
  // The shell script builds the release. Its standalone verifier runs disposable tests.
  if (imageExporter.test(file)) return 'code';
  if (releaseChecks.test(file)) return 'tests';
  if (
    !/\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/u.test(file) ||
    /(?:\.d\.ts$|\/(?:__fixtures__|messages|locales)\/)/u.test(file)
  ) {
    return null;
  }
  return file.includes('/__tests__/') || /\.(?:test|spec)\./u.test(file) ? 'tests' : 'code';
}

/** @typedef {{sha: string, date: string}} Change */
/** @typedef {{positions: number[], code?: Change, tests?: Change}} Topic */

/** Collect net changes against each first parent. Omit the oldest record because a
 * shallow boundary looks like an initial commit adding every file in the repository.
 * @param {string} directory
 * @param {string} revision
 */
export function collectHistory(directory, revision) {
  if (typeof revision !== 'string' || !revisionId.test(revision)) return null;
  try {
    const history = git(directory, [
      'log',
      '--first-parent',
      '--diff-merges=first-parent',
      '--no-renames',
      '--name-only',
      '--format=%x00%H %ct',
      '-n',
      String(windowSize + 1),
      revision,
      '--',
    ])
      .split('\0')
      .slice(1, -1);
    if (!history.length) return null;
    /** @type {Record<string, Topic>} */
    const topics = {};
    for (const name of Object.keys(scopes)) topics[name] = { positions: [] };
    let date = '';
    for (const [index, record] of history.entries()) {
      const [header, ...paths] = record.split('\n');
      const [sha, seconds] = header.split(' ');
      const change = { sha, date: new Date(Number(seconds) * 1000).toISOString().slice(0, 10) };

      date ||= change.date;
      const touched = new Set();
      for (const file of paths) {
        const kind = classify(file);
        if (!kind) continue;
        for (const [name, rules] of Object.entries(scopes)) {
          if (!rules.some((rule) => rule.test(file))) continue;
          topics[name][kind] ??= change;
          touched.add(name);
        }
      }
      for (const name of touched) topics[name].positions.push(history.length - index - 1);
    }
    return { sha: revision, date, total: history.length, topics };
  } catch {
    return null;
  }
}

// A Pages clone may contain only the tip. Fetch a bounded, blob-free public history
// into a disposable repository. Never deepen the developer's checkout or inherit auth.
export function websiteHistory(directory, repository, environment) {
  if (environment.CF_PAGES_BRANCH !== 'main') return null;
  const revision = environment.CF_PAGES_COMMIT_SHA;
  if (typeof revision !== 'string' || !revisionId.test(revision)) return null;
  const local = collectHistory(directory, revision);
  if (
    local?.total === windowSize ||
    !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/u.test(repository)
  ) {
    return local;
  }
  let temporary;
  try {
    temporary = mkdtempSync(path.join(tmpdir(), 'public-roadmap-'));
    git(temporary, ['init', '--bare']);
    git(temporary, [
      'fetch',
      '--no-tags',
      '--filter=blob:none',
      '--depth=' + (windowSize + 1),
      repository,
      revision,
    ]);
    return collectHistory(temporary, revision) ?? local;
  } catch {
    return local;
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}
