/**
 * Outside text reaches the terminal through `SafeText.tsx` only.
 *
 * What puts a string on the terminal is Ink, and it removes only some control sequences on the way.
 * `SafeText` sanitizes first, which protects a render site only as long as no product file goes
 * around it. This scan reads every product file of the package and fails on one that does: by taking
 * from Ink something that shows a string, by giving Ink's `Box` one of the two props it shows as
 * they are, by naming Ink's text element, by writing to the stream Ink renders to, or by handing
 * `RenderedText` a string no renderer here has sanitized.
 *
 * What of Ink shows a string is measured below rather than listed from memory, and a name this file
 * does not know is refused, so a component or a hook a later Ink adds has to be looked at before
 * product code can use it. It parses with TypeScript, so a comment or a message never matches.
 *
 * Two things it does not see. One is a direct write to `process.stdout`, which the package uses on
 * purpose for what Ink cannot carry, such as the title and the turn marks. The other is a component
 * that returns a bare string into a `Text`: `SafeText` sees the component, not what it returns.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Ink from 'ink';
import React from 'react';
import ts from 'typescript';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import CjkTextInput from '../CjkTextInput.js';
import { SafeText } from '../SafeText.js';
import { FakeTtyStdout } from './helpers/fake-tty.js';

import type { ReactElement } from 'react';

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONLY_ENTRY = 'SafeText.tsx';

/** An OSC 8 hyperlink, which Ink passes on to the terminal. */
const OUTSIDE = 'before\u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007after';

/** Outside text as the content of each component Ink exports. */
const WITH_OUTSIDE_CONTENT: Readonly<Record<string, () => ReactElement>> = {
  Box: () => <Ink.Box>{OUTSIDE}</Ink.Box>,
  Newline: () => React.createElement(Ink.Newline as React.FC, null, OUTSIDE),
  Spacer: () => React.createElement(Ink.Spacer as React.FC, null, OUTSIDE),
  Static: () => <Ink.Static items={[OUTSIDE]}>{(item) => item}</Ink.Static>,
  Text: () => <Ink.Text>{OUTSIDE}</Ink.Text>,
  Transform: () => <Ink.Transform transform={(line) => line}>{OUTSIDE}</Ink.Transform>,
};

/** What a product file may take from Ink: none of these shows a string it is given as content. */
const SHOWS_NO_CONTENT: ReadonlySet<string> = new Set([
  // Shows two of its props as they are; those are looked at below.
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
  // Hands over the stream Ink renders to. Its size may be read; writing to it is refused below.
  'useStdout',
]);

/** The elements Ink's own components render a string into. */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set(['ink-text', 'ink-virtual-text']);
/** What writes to a stream. */
const WRITES: ReadonlySet<string> = new Set(['write', 'end']);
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

/** Whether an expression can only be a string written in the source, or one sanitized in place. */
function isHarmlessLabel(value: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value))
    return isHarmlessLabel(value.expression);
  if (ts.isConditionalExpression(value))
    return isHarmlessLabel(value.whenTrue) && isHarmlessLabel(value.whenFalse);
  return (
    ts.isStringLiteralLike(value) ||
    (ts.isIdentifier(value) && value.text === 'undefined') ||
    (ts.isCallExpression(value) && value.expression.getText() === 'sanitizeTerminalText')
  );
}

const UNREADABLE = 'props this scan cannot read';

/**
 * Why Ink's `Box` may show outside text through its props, or undefined when it cannot. `aria-label`
 * takes the place of the content for a screen reader, and `borderStyle` may be an object of strings.
 */
function shownBoxProp(attributes: ts.JsxAttributes): string | undefined {
  const inObject = (value: ts.Expression): string | undefined => {
    if (ts.isParenthesizedExpression(value)) return inObject(value.expression);
    if (ts.isConditionalExpression(value))
      return inObject(value.whenTrue) ?? inObject(value.whenFalse);
    if (
      ts.isBinaryExpression(value) &&
      value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    )
      return inObject(value.right);
    if (!ts.isObjectLiteralExpression(value)) return UNREADABLE;
    return firstShown(value.properties);
  };
  const firstShown = (
    properties: ts.NodeArray<ts.JsxAttributeLike | ts.ObjectLiteralElementLike>,
  ): string | undefined => {
    for (const property of properties) {
      if (ts.isJsxSpreadAttribute(property) || ts.isSpreadAssignment(property)) {
        const shown = inObject(property.expression);
        if (shown !== undefined) return shown;
        continue;
      }
      if (property.name !== undefined && ts.isComputedPropertyName(property.name)) return UNREADABLE;
      const name = property.name?.getText().replace(/^['"]|['"]$/gu, '');
      if (name !== 'aria-label' && name !== 'borderStyle') continue;
      const given = ts.isJsxAttribute(property) || ts.isPropertyAssignment(property);
      const initializer = given ? property.initializer : undefined;
      const value =
        initializer !== undefined && ts.isJsxExpression(initializer)
          ? initializer.expression
          : (initializer as ts.Expression | undefined);
      if (value === undefined || !isHarmlessLabel(value)) return name;
    }
    return undefined;
  };
  return firstShown(attributes.properties);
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
  const boxes = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier;
      if (from !== undefined && ts.isStringLiteral(from) && isInk(from.text)) {
        const taken = takenFromInk(node);
        // What another file takes from here, this scan would not know for Ink's.
        if (ts.isExportDeclaration(node) && taken.length > 0) report(node, 'passes Ink on');
        for (const name of taken) {
          if (name === 'useStdout') holdsStream = true;
          if (!SHOWS_NO_CONTENT.has(name)) report(node, `takes ${name} from Ink`);
        }
        const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
        if (bindings !== undefined && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            if ((element.propertyName ?? element.name).text === 'Box') boxes.add(element.name.text);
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
      if (WRITES.has(node.text)) writes.push(node);
      if (boxes.has(node.text)) {
        const { parent } = node;
        if (ts.isJsxOpeningLikeElement(parent)) {
          const shown = shownBoxProp(parent.attributes);
          if (shown !== undefined) report(node, `gives Ink's Box ${shown}`);
        } else if (!ts.isJsxClosingElement(parent) && !ts.isTypeQueryNode(parent)) {
          report(node, "uses Ink's Box other than as a tag");
        }
      }
      if (node.text === 'RenderedText' && !isGuardedRenderedText(node))
        report(node, 'gives RenderedText something other than one call of a renderer that sanitizes');
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  if (holdsStream) for (const node of writes) report(node, 'writes to the stream Ink renders to');
  return found;
}

/** What Ink writes to a terminal for `element`. */
function writtenFor(element: ReactElement, on: { readonly screenReader: boolean }): string {
  const stdout = new FakeTtyStdout();
  Ink.render(element, {
    stdout: stdout.asInkStdout(),
    patchConsole: false,
    isScreenReaderEnabled: on.screenReader,
  }).unmount();
  return stdout.stream();
}

function productFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productFiles(path);
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

describe('outside text and what Ink exports', () => {
  it('reaches the terminal as the content of Text and Transform, and of no other component', () => {
    const components = Object.keys(Ink).filter((name) => /^[A-Z]/u.test(name));
    expect(Object.keys(WITH_OUTSIDE_CONTENT).sort()).toEqual(components.sort());

    const shows = (element: ReactElement): boolean => {
      try {
        return Ink.renderToString(element).includes('evil.example');
      } catch (error) {
        // Ink refuses a string that stands outside its text components.
        expect(String(error)).toContain('must be rendered inside <Text>');
        return false;
      }
    };
    const showing = components.filter((name) => shows(WITH_OUTSIDE_CONTENT[name]!()));
    expect(showing).toEqual(['Text', 'Transform']);
    for (const name of showing) expect(SHOWS_NO_CONTENT.has(name), name).toBe(false);
  });

  it('reaches the terminal through two props of Box, one of them for a screen reader only', () => {
    const label = <Ink.Box aria-label={OUTSIDE} />;
    expect(writtenFor(label, { screenReader: true })).toContain('evil.example');
    expect(writtenFor(label, { screenReader: false })).not.toContain('evil.example');

    const line = { top: '-', left: '|', right: '|', bottom: '-', topLeft: '+', topRight: OUTSIDE };
    const border = { ...line, bottomLeft: '+', bottomRight: '+' };
    expect(Ink.renderToString(<Ink.Box borderStyle={border} width={9} />)).toContain('evil.example');
  });

  it('is sanitized by SafeText wherever it stands in it, without a word from React', () => {
    // React reports a problem with children on the console, which Ink prints into the interface.
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => reported.mockRestore());
    const everywhere = (
      <SafeText>
        {OUTSIDE}
        {[OUTSIDE, new Set([OUTSIDE])]}
        <>
          {' '}
          <>{OUTSIDE}</>
        </>
        <SafeText bold>{OUTSIDE}</SafeText>
        <>{' '}</>
      </SafeText>
    );
    const shown = Ink.renderToString(everywhere);
    expect(shown.match(/before/gu)).toHaveLength(5);
    expect(shown).not.toContain('evil.example');

    const label = writtenFor(<SafeText aria-label={OUTSIDE}>row</SafeText>, { screenReader: true });
    expect(label).toContain('before');
    expect(label).not.toContain('evil.example');
    expect(reported).not.toHaveBeenCalled();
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
    ["export { Box } from 'ink';", 'passes Ink on'],
    ["export * from 'ink';", 'passes Ink on'],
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
    ["import { useStdout } from 'ink';\nuseStdout().stdout.end(name);", 'writes to the stream'],
    [
      "import { Box } from 'ink';\nconst row = <Box aria-label={name} />;",
      "gives Ink's Box aria-label",
    ],
    [
      "import { Box as Row } from 'ink';\nconst row = <Row {...(on ? {} : { borderStyle })}>x</Row>;",
      "gives Ink's Box borderStyle",
    ],
    ["import { Box } from 'ink';\nconst row = <Box {...props} />;", "gives Ink's Box props this scan"],
    [
      "import { Box } from 'ink';\nconst row = <Box {...{ ['aria-label']: name }} />;",
      "gives Ink's Box props this scan",
    ],
    ["import { Box } from 'ink';\nexport { Box };", "uses Ink's Box other than as a tag"],
    ["import { Box } from 'ink';\ncreateElement(Box, props);", "uses Ink's Box other than as a tag"],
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
    "import { Box } from 'ink';\nconst row = <Box borderStyle='round' aria-label='Rows' gap={n} />;",
    "import { Box } from 'ink';\nconst row = <Box aria-label={sanitizeTerminalText(name)} />;",
    "import { Box } from 'ink';\nconst row = <Box {...(on ? {} : { borderStyle: 'round' as const })} />;",
    "import { Box } from 'ink';\nconst row = <Box {...(on && { borderStyle: on ? 'round' : undefined })} />;",
    "import { Box } from 'ink';\ntype TProps = ComponentProps<typeof Box>;",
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
