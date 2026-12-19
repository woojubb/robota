import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeFrontmatter } from '../../packages/agent-framework/src/frontmatter/frontmatter-decoder.ts';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));

export function checkRepositoryMetadata(directory = root) {
  const files = [];
  for (const parent of ['.agent/skills', '.agents/skills', '.claude/skills']) {
    const folder = join(directory, parent);
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = posix.join(parent, entry.name, 'SKILL.md');
      if (existsSync(join(directory, path))) files.push({ path, profile: 'skill' });
    }
  }
  for (const parent of ['.agent/agents', '.agents/agents', '.claude/agents', '.claude/commands']) {
    const folder = join(directory, parent);
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      files.push({
        path: posix.join(parent, entry.name),
        profile: parent.endsWith('/commands') ? 'skill' : 'agent',
      });
    }
  }
  if (
    !files.some(({ path }) => path.startsWith('.agents/skills/')) ||
    !files.some(({ path }) => path.startsWith('.claude/agents/'))
  )
    throw new Error('Repository skill or agent metadata corpus is missing');
  for (const { path, profile } of files) {
    const result = decodeFrontmatter({
      source: path,
      profile,
      content: readFileSync(join(directory, path), 'utf8'),
    });
    if (!result.ok)
      throw new Error(`Invalid repository metadata: ${path}: ${JSON.stringify(result)}`);
  }
  return files.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(
      `Checked ${checkRepositoryMetadata(process.argv[2] ? resolve(process.argv[2]) : root)} repository metadata files`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
