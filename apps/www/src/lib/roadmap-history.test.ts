import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { collectHistory, websiteHistory } from '../../scripts/roadmap-history.mjs';
import en from '../messages/en.json';
import ko from '../messages/ko.json';

const browser = 'apps/assistant/src/server/turns/browser.ts';
const browserTest = 'apps/assistant/src/server/turns/__tests__/browser.test.ts';
const resume = 'packages/agent-session/src/session-resume.ts';

function repository() {
  const directory = mkdtempSync(join(tmpdir(), 'roadmap-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const env = {
    NODE_ENV: 'test' as const,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: directory,
    GIT_CONFIG_NOSYSTEM: '1',
    XDG_CONFIG_HOME: directory,
    GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z',
  };
  const git = (args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd: directory,
      env,
      input,
      encoding: 'utf8',
    }).trim();
  git(['init', '--quiet', '--template=', '--initial-branch=main']);
  git(['config', 'user.name', 'Private author']);
  git(['config', 'user.email', 'private@example.test']);
  function commit(day: number, ...paths: string[]) {
    for (const path of paths) {
      const file = join(directory, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `private content ${day}`);
    }
    env.GIT_COMMITTER_DATE = `2025-01-0${day}T00:00:00Z`;
    git(['add', '--', ...paths]);
    git(['commit', '-qm', 'Private work']);
    return git(['rev-parse', 'HEAD']);
  }
  return { directory, git, commit, env };
}

it('counts a merged branch once and retains separate code and test evidence at the pinned revision', () => {
  const { directory, git, commit, env } = repository();
  commit(1, resume);
  git(['checkout', '-qb', 'feature']);
  commit(2, browser);
  commit(3, browserTest);
  git(['checkout', '-q', 'main']);
  env.GIT_COMMITTER_DATE = '2025-01-04T00:00:00Z';
  git(['merge', '--no-ff', '-qm', 'Private integration', 'feature']);
  const merged = { sha: git(['rev-parse', 'HEAD']), date: '2025-01-04' };
  const tests = { sha: commit(5, browserTest), date: '2025-01-05' };
  const sha = commit(
    6,
    'apps/assistant/src/server/turns/browser.md',
    'apps/assistant/src/web/push/browser.ts',
    'apps/assistant/src/web/app/browser.ts',
    'apps/assistant/src/web/messages/browser-handoff/index.ts',
    'unrelated/private.ts',
  );

  expect(collectHistory(directory, merged.sha)?.topics['browser-handoff']).toEqual({
    positions: [0],
    code: merged,
    tests: merged,
  });
  const snapshot = collectHistory(directory, sha);
  expect(snapshot).toMatchObject({ sha, date: '2025-01-06', total: 3 });
  expect(snapshot?.topics['browser-handoff']).toEqual({ positions: [1, 0], code: merged, tests });
  expect(snapshot?.topics['resume']).toEqual({ positions: [] });
  expect(JSON.stringify(snapshot)).not.toMatch(/private|browser\.ts|session-resume/iu);
});

it('distinguishes unavailable history from a quiet topic', () => {
  const { directory, commit } = repository();
  const root = commit(1, browser);
  expect(collectHistory(directory, root)).toBeNull();
  expect(collectHistory(directory, 'f'.repeat(40))).toBeNull();
  const sha = commit(2, browserTest);
  expect(collectHistory(directory, sha)?.topics['browser-handoff']).toEqual({
    positions: [0],
    tests: { sha, date: '2025-01-02' },
  });
});

it('counts only the last sixty first-parent steps, including the oldest visible change', () => {
  const { directory, commit, git } = repository();
  commit(1, 'README.md');
  commit(2, resume);
  const sha = commit(3, 'packages/agent-platform-robota/src/web-access.ts');
  // Import the intervening empty commits in one process to keep the boundary test cheap.
  const steps = Array.from({ length: 59 }, (_, index) =>
    [
      'commit refs/heads/main',
      `committer Fixture <fixture@example.test> ${1735948800 + index} +0000`,
      'data 4',
      'step',
      index ? '' : `from ${sha}\n`,
      '',
    ].join('\n'),
  );
  git(['fast-import', '--quiet'], steps.join(''));
  const snapshot = collectHistory(directory, git(['rev-parse', 'HEAD']));
  expect(snapshot?.total).toBe(60);
  const release = { CF_PAGES_BRANCH: 'main', CF_PAGES_COMMIT_SHA: snapshot?.sha };
  expect(websiteHistory(directory, 'https://example.org/project', release)).toEqual(snapshot);
  expect(
    websiteHistory(directory, 'https://example.org/project', {
      ...release,
      CF_PAGES_BRANCH: 'preview',
    }),
  ).toBeNull();
  expect(
    websiteHistory(directory, 'https://example.org/project', {
      ...release,
      CF_PAGES_COMMIT_SHA: 'HEAD',
    }),
  ).toBeNull();
  expect(snapshot?.topics['resume']).toEqual({ positions: [] });
  expect(snapshot?.topics['guided-research']).toEqual({ positions: [0], code: { sha, date: '2025-01-03' } });
});

it('keeps the public renderer choice separate from live handoff and unrelated Docker changes', () => {
  const { directory, commit } = repository();
  commit(1, 'README.md');
  commit(2, 'docker/agent-browser-relay/relay.mjs');
  commit(3, 'docker/agent-browser/server.mjs');
  commit(4, 'apps/agent-server/cloudflare/browser-host.ts');
  const code = commit(5, 'apps/assistant/src/web/settings/BrowserHost.tsx');
  const tests = commit(6, 'apps/assistant/src/web/settings/__tests__/BrowserHost.test.tsx');
  const sha = commit(7, browser, 'docker/other/server.mjs', 'apps/assistant/src/web/settings/Place.tsx');
  const snapshot = collectHistory(directory, sha);
  expect(snapshot?.topics['browser-host']).toEqual({
    positions: [4, 3, 2, 1, 0],
    code: { sha: code, date: '2025-01-05' },
    tests: { sha: tests, date: '2025-01-06' },
  });
  expect(snapshot?.topics['browser-handoff'].positions).toEqual([5]);
});

it('distinguishes the image exporter from its executable release checks', () => {
  const { directory, commit } = repository();
  commit(1, 'README.md');
  const code = commit(2, 'docker/agent-paas/export-images.sh');
  const tests = commit(3, 'docker/agent-paas/verify-releases.mjs');
  const sha = commit(4, 'docker/agent-paas/export-images.mjs', 'docker/agent-paas/verify-releases.sh');
  expect(collectHistory(directory, sha)?.topics['portable-agents']).toEqual({
    positions: [1, 0],
    code: { sha: code, date: '2025-01-02' },
    tests: { sha: tests, date: '2025-01-03' },
  });
});

it('tracks each independent product direction even when several share the same area', () => {
  const { directory, commit } = repository();
  commit(1, 'README.md');
  const sources = {
    'failure-replay': 'packages/agent-core/src/testing/cassette-provider.ts',
    rehearsal: 'packages/agent-platform-robota/src/testing/index.ts',
    'project-memory': 'apps/assistant/src/server/memory/choose.ts',
    'compare-solutions': 'packages/agent-product/src/command/fork/fork-command.ts',
    'compare-models': 'packages/agent-framework/src/evals/runner.ts',
    artifacts: 'apps/assistant/src/shared/contract/artifacts.ts',
    'restore-files': 'packages/agent-product/src/command/rewind/rewind-command.ts',
    'agent-versions': 'packages/agent-platform-robota/src/agent-profile.ts',
    workflows: 'packages/agent-product/src/command/skills/skills-command.ts',
    'screen-evidence': 'packages/agent-cli/src/goal/goal-screen-evidence.ts',
    'portable-agents': 'apps/personal-agent-host/src/releases.ts',
  };
  const files = Object.values(sources);
  commit(2, ...files.filter((_, i) => i % 2 === 0));
  const sha = commit(3, ...files.filter((_, i) => i % 2 === 1));
  const snapshot = collectHistory(directory, sha);
  const tracked = Object.keys(snapshot!.topics).sort();
  expect(tracked).toEqual(Object.keys(en.roadmap.topics).sort());
  expect(tracked).toEqual(Object.keys(ko.roadmap.topics).sort());
  Object.keys(sources).forEach((id, index) => {
    expect(snapshot?.topics[id].positions, id).toEqual([index % 2]);
  });
});

it('keeps a general conversation or review change out of the planned editors and screenshots', () => {
  const { directory, commit } = repository();
  commit(1, 'README.md');
  const sha = commit(
    2,
    'apps/assistant/src/shared/contract/thread.ts',
    'packages/agent-cli/src/goal/goal-pull-request.ts',
    'packages/agent-platform-console/src/console/views/playground.ts',
  );
  const snapshot = collectHistory(directory, sha);
  expect(snapshot?.topics.artifacts.positions).toEqual([]);
  expect(snapshot?.topics['screen-evidence'].positions).toEqual([]);
  expect(snapshot?.topics.rehearsal.positions).toEqual([]);
});
