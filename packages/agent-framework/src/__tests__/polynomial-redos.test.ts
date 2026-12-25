/**
 * `js/polynomial-redos` regression floor for `agent-framework`.
 *
 * Each `describe` covers one parser that a quadratic regex would suit as well. The pair is deliberate:
 *
 * - a **pumped** test that pins the parse result for the string the regex stumbles over, {@link PUMP}
 *   characters of it. A linear parser answers at once; a quadratic one needs some minutes, so its case
 *   exceeds the hang bound and fails by name. No time is measured: the length is what tells the two apart.
 * - an **equivalence** test pinning the parse result for well-formed input, so the regex shape cannot be
 *   loosened back to the ambiguous form without a visible behavioural diff.
 *
 * Results that hold the pump are compared as booleans, so that a failure does not print it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../adapters/node-file-system.js';
import { AgentDefinitionLoader } from '../agents/agent-definition-loader.js';
import { sanitizeProviderProfileName } from '../command-api/provider/provider-profile-names.js';
import { decodeFrontmatter } from '../frontmatter/frontmatter-decoder.js';
import { parseTaskFile, readCurrentGitBranchFromNodeHost } from '../context/task-context.js';
import { ProjectMemoryStore, sanitizeTopic } from '../memory/project-memory-store.js';
import { createNodeHostContributionSourcesFixture } from '../testing/contribution-source-fixture.js';
import {
  createTrustedProjectAccessFixture,
  createTrustedProjectStateFixture,
} from '../testing/trusted-project-state-fixture.js';
import { createProviderSafeModelCommandToolName } from '../tools/model-command-tool-projection.js';
import { getWorkspaceProjectReader } from '../workspace-trust/index.js';

/**
 * Long enough that a quadratic scan of it exceeds the hang bound, and short enough that the scan ends
 * before a CI job is stopped: a parser is synchronous, so its case is reported only once it has returned.
 */
const PUMP = 1_000_000;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

describe('ProjectMemoryStore topic sanitiser', () => {
  it('sanitises a pumped dash run', () => {
    expect(sanitizeTopic(`x${'-'.repeat(PUMP)}y`)).toBe(`x${'-'.repeat(79)}`);
  });

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'keeps the sanitised topic for ordinary input',
    async () => {
      const dir = tempDir('agent-redos-memory-');
      const store = new ProjectMemoryStore(await createTrustedProjectStateFixture(dir, 'memory'));
      const result = store.append({ type: 'project', topic: '--Build & Env--', text: 'hello' });
      expect(result.topic).toBe('build-env');
    },
  );
});

describe('provider profile name sanitiser', () => {
  // The run collapses before it is trimmed; trimmed first, it is what the regex stumbles over.
  it('sanitises a pumped dash run', () => {
    expect(sanitizeProviderProfileName(`x${'-'.repeat(PUMP)}y`)).toBe('x-y');
  });

  it('keeps the sanitised name for ordinary input', () => {
    expect(sanitizeProviderProfileName('  --OpenAI Chat--  ')).toBe('openai-chat');
    expect(sanitizeProviderProfileName('---')).toBeUndefined();
    expect(sanitizeProviderProfileName(undefined)).toBeUndefined();
  });
});

describe('provider-safe model command tool name', () => {
  // The run collapses before it is trimmed; trimmed first, it is what the regex stumbles over.
  it('projects a pumped underscore run', () => {
    expect(createProviderSafeModelCommandToolName(`x${'_'.repeat(PUMP)}y`)).toBe('command_x_y');
  });

  it('keeps the projected tool name for ordinary input', () => {
    expect(createProviderSafeModelCommandToolName('/schedule')).toBe('command_schedule');
    expect(createProviderSafeModelCommandToolName('remote-control')).toBe('command_remote-control');
  });
});

describe('skill frontmatter list values', () => {
  const pumped = `---\nallowed-tools: "x${' '.repeat(PUMP)}y,z"\n---\nbody\n`;

  it('parses a pumped whitespace run', () => {
    const decoded = decodeFrontmatter({ source: 'pumped.md', content: pumped, profile: 'skill' });
    if (!decoded.ok) throw new Error('Expected the pumped document to decode.');
    const [first, ...rest] = decoded.metadata.allowedTools ?? [];
    expect(first === `x${' '.repeat(PUMP)}y`).toBe(true);
    expect(rest).toEqual(['z']);
  });

  it('keeps valid list splitting while refusing empty members', () => {
    expect(
      decodeFrontmatter({
        source: 'skill.md',
        content: '---\nallowed-tools: Read, Write, Bash\n---\n',
        profile: 'skill',
      }),
    ).toMatchObject({
      ok: true,
      metadata: { allowedTools: ['Read', 'Write', 'Bash'] },
    });
    expect(
      decodeFrontmatter({
        source: 'skill.md',
        content: '---\nallowed-tools: Read  Write\n---\n',
        profile: 'skill',
      }),
    ).toMatchObject({
      ok: true,
      metadata: { allowedTools: ['Read', 'Write'] },
    });
    expect(
      decodeFrontmatter({
        source: 'skill.md',
        content: '---\nallowed-tools: Read,,Write\n---\n',
        profile: 'skill',
      }).ok,
    ).toBe(false);
  });
});

describe('sweep — agent definition frontmatter list values (unflagged twin of the skill case)', () => {
  function loaderFor(frontmatter: string): AgentDefinitionLoader {
    const cwd = tempDir('agent-redos-agents-');
    const dir = join(cwd, '.agent', 'agents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'probe.md'), frontmatter, 'utf8');
    return new AgentDefinitionLoader(
      createNodeHostContributionSourcesFixture(cwd, join(cwd, 'home')),
      [],
      [join('.agent', 'agents')],
    );
  }

  it('parses a pumped whitespace run', () => {
    const loader = loaderFor(`---\ntools: "x${' '.repeat(PUMP)}y,z"\n---\nbody\n`);
    const [first, ...rest] = loader.loadAll()[0]?.tools ?? [];
    expect(first === `x${' '.repeat(PUMP)}y`).toBe(true);
    expect(rest).toEqual(['z']);
  });

  it('keeps the list split and trimming for valid input', () => {
    const loader = loaderFor('---\nname: probe\ntools: Read, Write, Bash\n---\nbody\n');
    expect(loader.loadAll()[0]?.tools).toEqual(['Read', 'Write', 'Bash']);
  });
});

describe('git worktree `gitdir:` pointer', () => {
  function repoWithGitFile(content: string): string {
    const dir = tempDir('agent-redos-gitdir-');
    writeFileSync(join(dir, '.git'), content, 'utf8');
    return dir;
  }

  it('takes a pumped whitespace run for no pointer, and goes on to the enclosing repository', () => {
    const outer = tempDir('agent-redos-enclosing-');
    mkdirSync(join(outer, '.git'));
    writeFileSync(join(outer, '.git', 'HEAD'), 'ref: refs/heads/enclosing\n', 'utf8');
    const cwd = join(outer, 'nested');
    mkdirSync(cwd);
    writeFileSync(join(cwd, '.git'), `gitdir:${' '.repeat(PUMP)}x\ny`, 'utf8');
    expect(readCurrentGitBranchFromNodeHost(cwd, new NodeFileSystem())).toBe('enclosing');
  });

  it('still follows a well-formed `gitdir:` pointer to the branch', () => {
    const gitDir = tempDir('agent-redos-realgit-');
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/feature/x\n', 'utf8');
    const cwd = repoWithGitFile(`gitdir: ${gitDir}\n`);
    expect(readCurrentGitBranchFromNodeHost(cwd, new NodeFileSystem())).toBe('feature/x');
  });
});

describe('sweep — task file open items (unflagged, same shape as the `gitdir:` pointer)', () => {
  function taskFile(content: string): { path: string; cwd: string } {
    const cwd = tempDir('agent-redos-task-');
    const path = 'task.md';
    writeFileSync(join(cwd, path), content, 'utf8');
    return { path, cwd };
  }

  it('takes a pumped whitespace run on a CR-only line for no item, and reads the next one', async () => {
    // A lone `\r` survives the `/\r?\n/` split, so one "line" can hold a run that never reaches `$`.
    const { path, cwd } = taskFile(`# T\n- [ ]${' '.repeat(PUMP)}x\ry\n- [ ] next\n`);
    const access = await createTrustedProjectAccessFixture(cwd);
    if (access.status !== 'trusted') throw new Error('Expected trusted project access.');
    expect(parseTaskFile(path, getWorkspaceProjectReader(access.authority)).openItems).toEqual([
      'next',
    ]);
  });

  it('keeps the open-item extraction for ordinary input', async () => {
    const { path, cwd } = taskFile('# T\n- [ ] first item\n- [x] done\n- [ ]   spaced  \n');
    const access = await createTrustedProjectAccessFixture(cwd);
    if (access.status !== 'trusted') throw new Error('Expected trusted project access.');
    expect(parseTaskFile(path, getWorkspaceProjectReader(access.authority)).openItems).toEqual([
      'first item',
      'spaced',
    ]);
  });
});
