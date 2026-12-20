import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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
  const compositionRoot = join(
    directory,
    'packages/agent-framework/src/plugins/host-bundle-plugin-loader.ts',
  );
  let compositionRootSeen = false;
  const nonProductionDirs = new Set(
    '__tests__ __fixtures__ __mocks__ examples node_modules dist build coverage .turbo'.split(' '),
  );
  const visitSource = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (nonProductionDirs.has(entry.name)) continue;
      const file = join(folder, entry.name);
      if (entry.isDirectory()) visitSource(file);
      if (
        !entry.isFile() ||
        !/\.tsx?$/u.test(entry.name) ||
        /\.(test|spec)\.tsx?$/u.test(entry.name)
      )
        continue;
      if (file === compositionRoot) compositionRootSeen = true;
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const inPackage = file.startsWith(join(directory, 'packages') + '/');
      const visit = (node) => {
        if (
          ts.isNewExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'BundlePluginLoader' &&
          file !== compositionRoot
        )
          throw new Error(`Bare bundle plugin loader in ${file}`);
        if (
          inPackage &&
          ((ts.isIdentifier(node) && node.text === 'TCommandEffect') ||
            ((ts.isStringLiteralLike(node) ||
              ts.isTemplateLiteralToken(node) ||
              ts.isRegularExpressionLiteral(node)) &&
              node.text.includes('tui-requested')) ||
            ((ts.isPropertyAssignment(node) ||
              ts.isPropertySignature(node) ||
              (ts.isPropertyDeclaration(node) && node.type) ||
              ts.isBindingElement(node) ||
              (ts.isParameter(node) && node.modifiers?.length)) &&
              (node.name?.text === 'effects' || node.propertyName?.text === 'effects')))
        )
          throw new Error(`Legacy command effect in ${file}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  };
  for (const parent of ['packages', 'apps'])
    for (const entry of readdirSync(join(directory, parent), { withFileTypes: true })) {
      const src = join(directory, parent, entry.name, 'src');
      if (entry.isDirectory() && existsSync(src)) visitSource(src);
    }
  if (!compositionRootSeen) throw new Error('Production composition root is missing');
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
