import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mergeCapabilityPacks } from '../../capability-pack/index.js';
import { BUILT_IN_AGENTS } from '@robota-sdk/agent-framework';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { createCodingPack } from '../coding-pack.js';

/**
 * `@robota-sdk/agent-product/coding` is the additive-axis proof: an `ICapabilityPack` that bundles
 * EXACTLY agent's current coding toolset (the built-in tools), the coding command modules, and the coding
 * subagents. The pack consumes `createDefaultTools()` and the assertion checks that composition does not
 * add, drop, or reorder that owned set.
 *
 * The pack is built by a FACTORY that takes the session's working directory, because a pack
 * whose file tools are constructed with no `cwd` would have carried a disarmed path guard if the leaf
 * accepted it. The leaf now refuses a missing root; the pack still requires one. The sandbox property is
 * asserted directly below, not assumed.
 */

/** Both roots sit, unmade, in one private per-run directory rather than at a fixed name under /tmp. */
const PRIVATE_BASE = mkdtempSync(join(tmpdir(), 'agent-pack-coding-'));
afterAll(() => rmSync(PRIVATE_BASE, { recursive: true, force: true }));
const CWD = join(PRIVATE_BASE, 'pack-coding-scope');
/** The minimal execution context the built-in file tools read — typed structurally so this package needs
 * no `@robota-sdk/agent-core` dependency just to run its own tools. */
const TOOL_CONTEXT = { toolName: 'Read', parameters: {} };

/** Run a tool and unwrap the inner `IToolInvocationResult` the built-in file tools return as JSON. */
async function invoke(
  pack: ReturnType<typeof createCodingPack>,
  name: string,
  parameters: Record<string, unknown>,
): Promise<{ success: boolean; error?: string }> {
  const tool = (pack.tools ?? []).find((candidate) => candidate.getName() === name);
  if (!tool) throw new Error(`pack does not contribute a ${name} tool`);
  const outcome = await tool.execute(parameters as never, TOOL_CONTEXT as never);
  return JSON.parse(String((outcome as { data?: unknown }).data)) as {
    success: boolean;
    error?: string;
  };
}

describe("codingPack — contributes exactly agent's current coding toolset", () => {
  it('contributes the default tool set itself, not a copy of it', () => {
    // The pack CONSUMES `createDefaultTools()`, so equal names are guaranteed by construction. What
    // is worth asserting is that nothing was added, dropped or reordered on the way through, and
    // that the pack still supplies no adapter, so the adapter-gated tools stay absent. The root is
    // required and is `CWD` on both sides, so the two are assembled alike.
    const expected = createDefaultTools({ cwd: CWD });
    const packTools = createCodingPack({ cwd: CWD }).tools ?? [];

    expect(packTools.map((tool) => tool.getName())).toEqual(expected.map((tool) => tool.getName()));
    expect(packTools).toHaveLength(expected.length);
    expect(
      packTools.map((tool) => tool.getName()),
      'an adapter-gated tool reached the pack, which supplies no adapter',
    ).not.toContain('CodebaseRetrieval');
  });

  it("bundles agent's built-in coding subagents", () => {
    const packSubagentNames = (createCodingPack({ cwd: CWD }).subagents ?? []).map(
      (agent) => agent.name,
    );
    expect(packSubagentNames).toEqual(BUILT_IN_AGENTS.map((agent) => agent.name));
    // The documented default three.
    expect(packSubagentNames).toEqual(['general-purpose', 'Explore', 'Plan']);
  });

  it('bundles the coding command modules (shell + editor + git)', () => {
    const packModuleNames = (createCodingPack({ cwd: CWD }).commandModules ?? []).map(
      (module) => module.name,
    );
    expect(packModuleNames).toEqual([
      'agent-command-shell',
      'agent-command-editor',
      'agent-command-git',
    ]);
  });

  it('has a stable pack id', () => {
    expect(createCodingPack({ cwd: CWD }).id).toBe('coding');
  });
});

describe('codingPack — the file tools are SCOPED to the supplied cwd', () => {
  it('DENIES a Read outside the working directory', async () => {
    const result = await invoke(createCodingPack({ cwd: CWD }), 'Read', {
      filePath: '/etc/hostname',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('outside the working directory');
  });

  it('DENIES a Write outside the working directory', async () => {
    const result = await invoke(createCodingPack({ cwd: CWD }), 'Write', {
      filePath: '/etc/pack-coding-should-never-write',
      content: 'nope',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('outside the working directory');
  });

  it('DENIES an Edit outside the working directory', async () => {
    const result = await invoke(createCodingPack({ cwd: CWD }), 'Edit', {
      filePath: '/etc/hostname',
      oldString: 'a',
      newString: 'b',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('outside the working directory');
  });

  // The reachability floor. Asserting the containment through the PACK, not through the tool
  // factory, is what pins that the pack hands its `cwd` to Glob and Grep too.
  it('DENIES a Glob rooted outside the working directory', async () => {
    const result = await invoke(createCodingPack({ cwd: CWD }), 'Glob', {
      pattern: '*',
      path: '/etc',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('outside the working directory');
  });

  it('DENIES a Grep rooted outside the working directory', async () => {
    const result = await invoke(createCodingPack({ cwd: CWD }), 'Grep', {
      pattern: 'root',
      path: '/etc',
      outputMode: 'content',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('outside the working directory');
  });

  it('scopes each pack instance to ITS OWN cwd — two packs do not share a scope', async () => {
    const other = await invoke(
      createCodingPack({ cwd: join(PRIVATE_BASE, 'pack-coding-other') }),
      'Read',
      {
        filePath: `${CWD}/inside.txt`,
      },
    );

    // Outside the OTHER pack's root, so denied — the scope travels with the instance, not the module.
    expect(other.success).toBe(false);
    expect(other.error).toContain('outside the working directory');
  });
});

/** The pack hands the caller's search deadline to the Grep tool it builds. */
describe('codingPack — a search deadline reaches its Grep tool', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['ends a search at the time the options name', { grepDeadlineMs: 750 }, 750],
    ['leaves a search its two seconds when they name none', {}, 2000],
  ])('%s', async (_title, options, deadlineMs) => {
    const cwd = mkdtempSync(join(PRIVATE_BASE, 'deadline-'));
    // The match backtracks for years, so nothing but the deadline can end it.
    writeFileSync(join(cwd, 'runaway.txt'), `${'a'.repeat(60)}!`);
    const pack = createCodingPack({ cwd, ...options });
    const setTimer = vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce((passDeadline) => {
      queueMicrotask(passDeadline);
      return undefined as never;
    });

    await expect(invoke(pack, 'Grep', { pattern: '^(a+)+$' })).rejects.toMatchObject({
      reason: 'timeout',
    });
    expect(setTimer.mock.calls[0]?.[1]).toBe(deadlineMs);
  });

  it('is refused by the name the pack takes it under when no timer holds it', () => {
    expect(() => createCodingPack({ cwd: CWD, grepDeadlineMs: Infinity })).toThrow(
      /\bgrepDeadlineMs must be a whole number of milliseconds/,
    );
  });
});

/** The pack hands the caller's editor access to the file tools it builds. */
describe('codingPack — an editor access reaches its file tools', () => {
  it("Read returns the editor's text and Write lands in the editor", async () => {
    const requests: string[] = [];
    const editorFiles = () => ({
      pathAuthority: 'stable-root' as const,
      readTextFile: async (path: string) => {
        requests.push(`read ${path}`);
        return 'EDITOR TEXT';
      },
      writeTextFile: async (path: string) => {
        requests.push(`write ${path}`);
      },
    });
    const pack = createCodingPack({ cwd: PRIVATE_BASE, editorFiles });
    const read = (await invoke(pack, 'Read', { filePath: 'unsaved.txt' })) as { output?: string };
    expect(read.output).toContain('EDITOR TEXT');
    expect((await invoke(pack, 'Write', { filePath: 'out.txt', content: 'x' })).success).toBe(true);
    expect(requests).toEqual([
      `read ${join(PRIVATE_BASE, 'unsaved.txt')}`,
      `write ${join(PRIVATE_BASE, 'out.txt')}`,
    ]);
  });
});

describe('codingPack — is a well-formed additive pack', () => {
  it('merges cleanly on top of empty base modules with no rejections', () => {
    const { merged, rejected } = mergeCapabilityPacks([], [createCodingPack({ cwd: CWD })]);

    expect(rejected).toEqual([]);
    expect(merged.commandModules.map((m) => m.name)).toEqual([
      'agent-command-shell',
      'agent-command-editor',
      'agent-command-git',
    ]);
    expect(merged.tools.length).toBeGreaterThan(0);
    expect(merged.subagents.map((a) => a.name)).toContain('Explore');
  });
});
