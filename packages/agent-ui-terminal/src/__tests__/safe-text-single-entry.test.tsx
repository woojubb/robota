/**
 * Outside text reaches the terminal through `SafeText.tsx` only.
 *
 * What puts a string on the terminal is Ink, and it removes only some control sequences on the way.
 * `SafeText` sanitizes first, so it protects a render site exactly as long as no product file goes
 * around it. This scan reads every product file of the package and fails on one that does: by taking
 * from Ink something that shows a string, by naming Ink's text element, by writing to the stream Ink
 * renders to, or by handing `RenderedText` a string no renderer here has sanitized.
 *
 * Which of Ink's components show a string is measured below rather than listed from memory, and a
 * name this file does not know is refused, so a component or a hook a later Ink adds has to be looked
 * at before product code can use it.
 *
 * It does not see a direct `process.stdout.write`, which the title, the bell and the turn marks use
 * on purpose. It parses with TypeScript, so a comment or a message never matches.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Ink from 'ink';
import React from 'react';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import CjkTextInput from '../CjkTextInput.js';

import type { ReactElement } from 'react';

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONLY_ENTRY = 'SafeText.tsx';

/** An OSC 8 hyperlink, which Ink passes on to the terminal. */
const OUTSIDE = 'before\u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007after';

/** Outside text handed to each component Ink exports, in the way that component takes content. */
const WITH_OUTSIDE_TEXT: Readonly<Record<string, () => ReactElement>> = {
  Box: () => <Ink.Box>{OUTSIDE}</Ink.Box>,
  Newline: () => React.createElement(Ink.Newline as React.FC, null, OUTSIDE),
  Spacer: () => React.createElement(Ink.Spacer as React.FC, null, OUTSIDE),
  Static: () => <Ink.Static items={[OUTSIDE]}>{(item) => item}</Ink.Static>,
  Text: () => <Ink.Text>{OUTSIDE}</Ink.Text>,
  Transform: () => <Ink.Transform transform={(line) => line}>{OUTSIDE}</Ink.Transform>,
};

/** What a product file may take from Ink: none of these shows a string it is given. */
const SHOWS_NO_STRING: ReadonlySet<string> = new Set([
  'Box',
  'Newline',
  'Spacer',
  'Static',
  'render',
  'useApp',
  'useBoxMetrics',
  'useCursor',
  'useInput',
  'usePaste',
  'useWindowSize',
  // Hands over the stream Ink renders to. Its size may be read; `write` on it is refused below.
  'useStdout',
]);

/** The elements Ink's own components render a string into. */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set(['ink-text', 'ink-virtual-text']);
/** The renderers whose output `RenderedText` may show: both sanitize what they are given. */
const SANITIZING_RENDERERS: ReadonlySet<string> = new Set(['renderMarkdown', 'renderWithCursor']);

const RULE =
  "only SafeText.tsx may put a string on the terminal; render it with Text from './SafeText.js'";

function isInk(specifier: string): boolean {
  return specifier === 'ink' || specifier.startsWith('ink/');
}

/** The names a statement takes from Ink at run time; `*` stands for the whole module. */
function takenFromInk(statement: ts.ImportDeclaration | ts.ExportDeclaration): string[] {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause === undefined) return [];
  const typeOnly = ts.isImportClause(clause)
    ? clause.phaseModifier === ts.SyntaxKind.TypeKeyword
    : clause.isTypeOnly;
  if (typeOnly) return [];
  const bindings = ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause;
  const named =
    bindings !== undefined && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
      ? [...bindings.elements]
          .filter((element) => !element.isTypeOnly)
          .map((element) => (element.propertyName ?? element.name).text)
      : undefined;
  const wholeModule = ts.isImportClause(clause)
    ? clause.name !== undefined || (bindings !== undefined && named === undefined)
    : named === undefined;
  return [...(named ?? []), ...(wholeModule ? ['*'] : [])];
}

/** What stands between the tags of a JSX element, when that is exactly one expression. */
function onlyExpression(tag: ts.JsxOpeningLikeElement): ts.Expression | undefined {
  if (!ts.isJsxElement(tag.parent)) return undefined;
  const content = tag.parent.children.filter(
    (child) => !(ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces),
  );
  const [only] = content;
  return content.length === 1 && only !== undefined && ts.isJsxExpression(only)
    ? only.expression
    : undefined;
}

/** Whether this `RenderedText` is an import, a closing tag, or a tag around a renderer's call. */
function isGuardedRenderedText(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isImportSpecifier(parent)) return parent.propertyName === undefined;
  if (ts.isJsxClosingElement(parent)) return true;
  if (!ts.isJsxOpeningElement(parent)) return false;
  const shown = onlyExpression(parent);
  return (
    shown !== undefined &&
    ts.isCallExpression(shown) &&
    ts.isIdentifier(shown.expression) &&
    SANITIZING_RENDERERS.has(shown.expression.text)
  );
}

/** Every way `source` goes around `SafeText.tsx`, as `<file>:<line> <what it does>`. */
function waysAround(file: string, source: string): string[] {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const report = (node: ts.Node, what: string): void => {
    const { line } = root.getLineAndCharacterOfPosition(node.getStart(root));
    found.push(`${file}:${line + 1} ${what}: ${RULE}`);
  };
  let holdsStream = false;
  const writes: ts.Node[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier;
      if (from !== undefined && ts.isStringLiteral(from) && isInk(from.text)) {
        for (const name of takenFromInk(node)) {
          if (name === 'useStdout') holdsStream = true;
          if (!SHOWS_NO_STRING.has(name)) report(node, `takes ${name} from Ink`);
        }
        return;
      }
    }
    // A type has no run time, so `typeof import('ink')` shows nothing.
    if (ts.isImportTypeNode(node)) return;
    if (ts.isStringLiteralLike(node)) {
      if (isInk(node.text)) report(node, 'loads Ink by name');
      if (TEXT_ELEMENTS.has(node.text)) report(node, `names Ink's element ${node.text}`);
    }
    if (ts.isJsxOpeningLikeElement(node) && TEXT_ELEMENTS.has(node.tagName.getText(root)))
      report(node, `names Ink's element ${node.tagName.getText(root)}`);
    if (ts.isIdentifier(node)) {
      if (node.text === 'write') writes.push(node);
      if (node.text === 'RenderedText' && !isGuardedRenderedText(node))
        report(node, 'gives RenderedText something other than one call of a renderer that sanitizes');
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  if (holdsStream) for (const node of writes) report(node, 'writes to the stream Ink renders to');
  return found;
}

function productFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productFiles(path);
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

describe('outside text and what Ink exports', () => {
  it('reaches the terminal as it is through Text and Transform, and through no other component', () => {
    const components = Object.keys(Ink).filter((name) => /^[A-Z]/u.test(name));
    expect(Object.keys(WITH_OUTSIDE_TEXT).sort()).toEqual(components.sort());

    const shows = (element: ReactElement): boolean => {
      try {
        return Ink.renderToString(element).includes('evil.example');
      } catch (error) {
        // Ink refuses a string that stands outside its text components.
        expect(String(error)).toContain('must be rendered inside <Text>');
        return false;
      }
    };
    const showing = components.filter((name) => shows(WITH_OUTSIDE_TEXT[name]!()));
    expect(showing).toEqual(['Text', 'Transform']);
    for (const name of showing) expect(SHOWS_NO_STRING.has(name), name).toBe(false);
  });

  it('is sanitized by the input line, which RenderedText shows', () => {
    const line = Ink.renderToString(<CjkTextInput value={OUTSIDE} onChange={() => {}} />);
    expect(line).toContain('before');
    expect(line).not.toContain('evil.example');
  });
});

describe('product files put a string on the terminal through SafeText.tsx', () => {
  it('and none goes around it', () => {
    const files = productFiles(SRC_ROOT).map((path) => ({
      file: relative(SRC_ROOT, path).split(sep).join('/'),
      source: readFileSync(path, 'utf8'),
    }));
    // The entry itself takes Ink's Text: a scan that finds nothing there reads nothing.
    const entry = files.find(({ file }) => file === ONLY_ENTRY);
    expect(waysAround(ONLY_ENTRY, entry?.source ?? '')).not.toEqual([]);

    const around = files
      .filter(({ file }) => file !== ONLY_ENTRY)
      .flatMap(({ file, source }) => waysAround(file, source));
    expect(around).toEqual([]);
  });

  it.each([
    ["import { Box, Text } from 'ink';", 'takes Text from Ink'],
    ["import {\n  Box, // one; two\n  Text as InkText,\n} from 'ink';", 'takes Text from Ink'],
    ["import { Transform } from 'ink';", 'takes Transform from Ink'],
    ["import { useStderr } from 'ink';", 'takes useStderr from Ink'],
    ["import { AddedLater } from 'ink';", 'takes AddedLater from Ink'],
    ["import * as ink from 'ink';", 'takes * from Ink'],
    ["import ink from 'ink';", 'takes * from Ink'],
    ["export { Text } from 'ink';", 'takes Text from Ink'],
    ["export * from 'ink';", 'takes * from Ink'],
    ["import Text from 'ink/build/components/Text.js';", 'takes * from Ink'],
    ["const ink = await import('ink');", 'loads Ink by name'],
    ["const ink = require('ink');", 'loads Ink by name'],
    ["React.createElement('ink-text', null, name);", "names Ink's element ink-text"],
    ['const row = <ink-text>{name}</ink-text>;', "names Ink's element ink-text"],
    [
      "import { useStdout } from 'ink';\nconst { write } = useStdout();",
      'writes to the stream Ink renders to',
    ],
    [
      "import { useStdout } from 'ink';\nconst { stdout } = useStdout();\nstdout.write(name);",
      'writes to the stream Ink renders to',
    ],
    ['const row = <RenderedText>{name}</RenderedText>;', 'gives RenderedText'],
    ['const row = <RenderedText>{renderMarkdown(text)}{name}</RenderedText>;', 'gives RenderedText'],
    ['const row = <RenderedText>name: {renderMarkdown(text)}</RenderedText>;', 'gives RenderedText'],
    ['const row = <RenderedText children={name} />;', 'gives RenderedText'],
    ['React.createElement(RenderedText, null, name);', 'gives RenderedText'],
    ["import { RenderedText as Raw } from './SafeText.js';", 'gives RenderedText'],
    ["export { RenderedText } from './SafeText.js';", 'gives RenderedText'],
  ])('a file that does is named with what it does: %s', (source, what) => {
    const [first] = waysAround('Row.tsx', source);
    expect(first).toMatch(/^Row\.tsx:\d+ /u);
    expect(first).toContain(what);
    expect(first).toContain(RULE);
  });

  it.each([
    "import { Box, Static, useInput } from 'ink';",
    "import type { Key, TextProps } from 'ink';",
    "import { Box, type TextProps } from 'ink';",
    "type TInk = typeof import('ink');",
    "// import { Text } from 'ink';\nimport { Text } from './SafeText.js';",
    "import { useStdout } from 'ink';\nconst columns = useStdout().stdout.columns;",
    "const row = (\n  <RenderedText wrap=\"wrap\">\n    {renderMarkdown(text)}\n  </RenderedText>\n);",
  ])('a file that does not is left alone: %s', (source) => {
    expect(waysAround('Row.tsx', source)).toEqual([]);
  });
});
