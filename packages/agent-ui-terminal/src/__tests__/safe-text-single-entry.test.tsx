/**
 * Outside text reaches the terminal through `SafeText.tsx` only.
 *
 * What puts a string on the terminal is Ink, and it removes only some control sequences on the way.
 * `SafeText` sanitizes first, which protects a render site only as long as no product file goes
 * around it. This scan reads every product file of the package and fails on one that does: by taking
 * from Ink something that shows a string, by giving Ink's `Box` one of the two props that show any
 * string, by adding props to an element after its tag, by naming Ink's text element, by mounting a
 * tree without the boundary of `render-tree.tsx`, by loading a package that brings Ink with it, a
 * file this scan does not read or `node:module`, by doing more with the stream Ink renders to than
 * follow its size, or by handing `RenderedText` a string no renderer here has sanitized.
 *
 * What of Ink shows a string is measured below rather than listed from memory, and a name this file
 * does not know is refused, so a component or a hook a later Ink adds has to be looked at before
 * product code can use it. It parses with TypeScript, so a comment or a message never matches.
 *
 * It catches a mistake, not someone set on getting past it: it goes by the names in the source, so any
 * function called `renderMarkdown` counts as the renderer of that name. And it does not see:
 *
 * - a write past Ink: to `process.stdout` or `process.stderr`, which the package does on purpose for
 *   what Ink cannot carry, such as the title and the turn marks, or through `console`;
 * - a component that returns a bare string into a `Text`: `SafeText` sees the component, not what it
 *   returns;
 * - a package that shows text through Ink without a dependency on it in its manifest;
 * - a module loaded other than by an import, an export or a call spelled `require`, such as through
 *   `require` under a second name or `process.getBuiltinModule`.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Ink from 'ink';
import React from 'react';
import ts from 'typescript';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import CjkTextInput from '../CjkTextInput.js';
import { RenderedText, SafeText } from '../SafeText.js';
import { FakeTtyStdout } from './helpers/fake-tty.js';

import type { TextProps } from 'ink';
import type { ReactElement } from 'react';

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONLY_ENTRY = 'SafeText.tsx';
/** The only file that may take Ink's `render`: it stops the errors Ink would show itself. */
const ONLY_MOUNT = 'render-tree.tsx';
const MODULE_EXTENSION = /\.[cm]?[jt]sx?$/u;
/** The checkout. No package is looked for above it, where another machine has other folders. */
const WORKSPACE = realpathSync(fileURLToPath(new URL('../../../..', import.meta.url)));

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

/** Every prop of Ink's `Text` beside its content; the type refuses this list when Ink adds one. */
const TEXT_PROPS: Readonly<Record<Exclude<keyof TextProps, 'children'>, true>> = {
  'aria-hidden': true,
  'aria-label': true,
  backgroundColor: true,
  bold: true,
  color: true,
  dimColor: true,
  inverse: true,
  italic: true,
  strikethrough: true,
  underline: true,
  wrap: true,
};

/** What a product file may take from Ink: none of these shows a string it is given as content. */
const SHOWS_NO_CONTENT: ReadonlySet<string> = new Set([
  // Two of its props show any string; those are looked at below.
  'Box',
  'Newline',
  'Spacer',
  'Static',
  'useApp',
  'useBoxMetrics',
  'useCursor',
  'useInput',
  'usePaste',
  'useWindowSize',
  // Hands over the stream Ink renders to, of which a file may follow the size and no more.
  'useStdout',
]);

/** The elements Ink's own components render a string into. */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set(['ink-text', 'ink-virtual-text']);
/** The props of `Box` that show any string, and those of `RenderedText` that could. */
const BOX_SHOWS: ReadonlySet<string> = new Set(['aria-label', 'borderStyle']);
const RENDERED_TEXT_SHOWS: ReadonlySet<string> = new Set(['aria-label', 'children']);
/** All a file may use of the stream Ink renders to; the calls answer with the stream itself. */
const STREAM_SIZE: ReadonlySet<string> = new Set(['columns', 'rows']);
const STREAM_EVENTS: ReadonlySet<string> = new Set(['on', 'off']);
/** The hooks of React that take the stream in a dependency list, where it is only compared. */
const COMPARING_HOOKS: ReadonlySet<string> = new Set(['useCallback', 'useEffect']);
/** The renderers whose output `RenderedText` may show: both sanitize what they are given. */
const SANITIZING_RENDERERS: ReadonlySet<string> = new Set(['renderMarkdown', 'renderWithCursor']);

const STREAM = 'hands on the stream Ink renders to, or takes more from it than its size';
const RULE =
  "only SafeText.tsx may put a string on the terminal; render it with Text from './SafeText.js'";

function isInk(specifier: string): boolean {
  return specifier === 'ink' || specifier.startsWith('ink/');
}

type TModuleStatement = ts.ImportDeclaration | ts.ExportDeclaration;

function isTypeOnly(statement: TModuleStatement): boolean {
  return ts.isImportDeclaration(statement)
    ? statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
    : statement.isTypeOnly;
}

/** The names a statement takes from Ink at run time; `*` stands for the whole module. */
function takenFromInk(statement: TModuleStatement): string[] {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause === undefined || isTypeOnly(statement)) return [];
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

/**
 * The manifest of the package `name` for a file in `directory`, from the `node_modules` folders up to
 * `workspace`. Node would also look above it and where `NODE_PATH` says, which depends on the machine
 * and on how the tests were started.
 */
function manifestOf(name: string, directory: string, workspace: string): string | undefined {
  const manifest = join(directory, 'node_modules', name, 'package.json');
  // What is installed may be a link; its own packages stand beside the place it leads to.
  if (existsSync(manifest)) return realpathSync(manifest);
  const above = dirname(directory);
  return directory === workspace || above === directory
    ? undefined
    : manifestOf(name, above, workspace);
}

/** Whether the package of `manifest` is Ink, whatever its folder is called, or depends on it. */
function bringsInk(manifest: string, workspace: string, seen = new Set<string>()): boolean {
  if (seen.has(manifest)) return false;
  seen.add(manifest);
  const read = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, unknown>;
  if (read['name'] === 'ink') return true;
  const names = ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((kind) =>
    Object.keys((read[kind] ?? {}) as object),
  );
  if (names.includes('ink')) return true;
  return names.some((name) => {
    const next = manifestOf(name, dirname(manifest), workspace);
    // An optional package that is not installed cannot be loaded either.
    return next !== undefined && bringsInk(next, workspace, seen);
  });
}

/** Where a file stands, and the workspace whose packages it may load. */
interface IPlace {
  readonly directory: string;
  readonly workspace: string;
}

/** The product files under `directory`: TypeScript and JavaScript, in every extension they have. */
function productFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productFiles(path);
    return MODULE_EXTENSION.test(entry.name) ? [path] : [];
  });
}

/** What a path to a module names whatever its extension is: `./Row.js` stands for `Row.tsx`. */
function moduleAt(path: string): string {
  return path.replace(MODULE_EXTENSION, '');
}

const READ_HERE: ReadonlySet<string> = new Set(productFiles(SRC_ROOT).map(moduleAt));

/** Why a file may not load `specifier`, or undefined when it may. Ink itself is not judged here. */
function refusedModule(specifier: string, place: IPlace): string | undefined {
  if (/^[./]/u.test(specifier))
    return READ_HERE.has(moduleAt(resolve(place.directory, specifier)))
      ? undefined
      : `loads ${specifier}, which this scan does not read`;
  // Its `createRequire` makes a `require` of any name.
  if (/^(?:node:)?module$/u.test(specifier))
    return `loads ${specifier}, which can load a package under a name this scan does not know`;
  if (isBuiltin(specifier) || isInk(specifier)) return undefined;
  const name = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  const manifest = manifestOf(name, place.directory, place.workspace);
  if (manifest === undefined) return `loads ${name}, which is not installed`;
  return bringsInk(manifest, place.workspace)
    ? `loads ${name}, which brings Ink with it`
    : undefined;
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
 * Which of the props `shows` a tag gives a string that may be outside text, or that the scan cannot
 * read what it is given; undefined when neither. `aria-label` takes the place of the content for a
 * screen reader, and `borderStyle` may be an object of strings. `Box` shows its role and its states
 * too, which their types hold to fixed words.
 */
function shownProp(attributes: ts.JsxAttributes, shows: ReadonlySet<string>): string | undefined {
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
      if (property.name !== undefined && ts.isComputedPropertyName(property.name))
        return UNREADABLE;
      const name = property.name?.getText().replace(/^['"]|['"]$/gu, '');
      if (name === undefined || !shows.has(name)) continue;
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

/** Whether this use of the stream Ink renders to only follows its size, and keeps it in the file. */
function followsSize(stream: ts.Expression): boolean {
  const { parent } = stream;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === stream) {
    if (STREAM_SIZE.has(parent.name.text)) return true;
    const call = parent.parent;
    return (
      STREAM_EVENTS.has(parent.name.text) &&
      ts.isCallExpression(call) &&
      call.expression === parent &&
      ts.isExpressionStatement(call.parent)
    );
  }
  return (
    ts.isArrayLiteralExpression(parent) &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.arguments[1] === parent &&
    COMPARING_HOOKS.has(parent.parent.expression.getText())
  );
}

/** The name `const { stdout } = useStdout()` gives the stream, when it is taken that way. */
function streamName(call: ts.CallExpression): string | undefined {
  const { parent } = call;
  if (!ts.isVariableDeclaration(parent) || !ts.isObjectBindingPattern(parent.name))
    return undefined;
  const [only, ...others] = parent.name.elements;
  if (only === undefined || others.length > 0 || only.dotDotDotToken !== undefined)
    return undefined;
  const taken = (only.propertyName ?? only.name).getText();
  return taken === 'stdout' && ts.isIdentifier(only.name) ? only.name.text : undefined;
}

/** Every way `source` goes around `SafeText.tsx`, as `<file>:<line> <what it does>`. */
function waysAround(
  file: string,
  source: string,
  place: IPlace = { directory: dirname(join(SRC_ROOT, file)), workspace: WORKSPACE },
): string[] {
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const report = (node: ts.Node, what: string): void => {
    const { line } = root.getLineAndCharacterOfPosition(node.getStart(root));
    found.push(`${file}:${line + 1} ${what}: ${RULE}`);
  };
  const reportModule = (node: ts.Node, specifier: string): void => {
    const refused = refusedModule(specifier, place);
    if (refused !== undefined) report(node, refused);
  };
  /** The names this file has for what it takes from Ink. */
  const inkNames = new Map<string, string>();
  const streams = new Set<string>();
  const identifiers: ts.Identifier[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const module = node.moduleSpecifier;
      if (module !== undefined && ts.isStringLiteral(module) && isInk(module.text)) {
        const taken = takenFromInk(node);
        // What another file takes from here, this scan would not know for Ink's.
        if (ts.isExportDeclaration(node) && taken.length > 0) report(node, 'passes Ink on');
        for (const name of taken)
          if (name === 'render') {
            if (file !== ONLY_MOUNT) report(node, `mounts a tree past ${ONLY_MOUNT}`);
          } else if (!SHOWS_NO_CONTENT.has(name)) report(node, `takes ${name} from Ink`);
        const bindings = ts.isImportDeclaration(node)
          ? node.importClause?.namedBindings
          : undefined;
        if (bindings !== undefined && ts.isNamedImports(bindings))
          for (const { name, propertyName } of bindings.elements)
            inkNames.set(name.text, (propertyName ?? name).text);
        return;
      }
      if (module !== undefined && ts.isStringLiteral(module) && !isTypeOnly(node))
        reportModule(node, module.text);
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    )
      reportModule(node, node.moduleReference.expression.text);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(root) === 'require')
    ) {
      const [module] = node.arguments;
      if (module !== undefined && ts.isStringLiteralLike(module)) reportModule(node, module.text);
      else report(node, 'loads a module whose name this scan cannot read');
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
      identifiers.push(node);
      const { parent } = node;
      if (inkNames.get(node.text) === 'Box') {
        if (ts.isJsxOpeningLikeElement(parent)) {
          const shown = shownProp(parent.attributes, BOX_SHOWS);
          if (shown !== undefined) report(node, `gives Ink's Box ${shown}`);
        } else if (!ts.isJsxClosingElement(parent) && !ts.isTypeQueryNode(parent)) {
          report(node, "uses Ink's Box other than as a tag");
        }
      }
      if (inkNames.get(node.text) === 'useStdout' && !ts.isTypeQueryNode(parent)) {
        const call = ts.isCallExpression(parent) && parent.expression === node ? parent : undefined;
        const stream = call && streamName(call);
        if (stream !== undefined) streams.add(stream);
        else if (
          call === undefined ||
          !ts.isPropertyAccessExpression(call.parent) ||
          call.parent.name.text !== 'stdout' ||
          !followsSize(call.parent)
        )
          report(node, STREAM);
      }
      // The element may be Ink's `Box`, and the props it is given here are not looked at.
      if (node.text === 'cloneElement') report(node, 'gives an element props after its tag');
      if (node.text === 'RenderedText') {
        if (!isGuardedRenderedText(node))
          report(
            node,
            'gives RenderedText something other than one call of a renderer that sanitizes',
          );
        else if (ts.isJsxOpeningElement(parent)) {
          const shown = shownProp(parent.attributes, RENDERED_TEXT_SHOWS);
          if (shown !== undefined) report(node, `gives RenderedText ${shown}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  for (const node of identifiers) {
    const { parent } = node;
    if (!streams.has(node.text) || ts.isTypeQueryNode(parent)) continue;
    // A name being given, and the name in `other.stdout`, are not the stream; a default value is.
    if (ts.isBindingElement(parent) && parent.initializer !== node) continue;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) continue;
    if (!followsSize(node)) report(node, STREAM);
  }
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

/** A folder with a manifest in each of `packages`, and `links` that lead from one path to another. */
function installed(
  packages: Readonly<Record<string, object>>,
  links: Readonly<Record<string, string>>,
): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'safe-text-packages-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, manifest] of Object.entries(packages)) {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(manifest));
  }
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    // Windows lets anyone make a junction; elsewhere the kind is ignored.
    symlinkSync(join(root, target), join(root, path), 'junction');
  }
  return root;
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

  it('reaches the terminal through one prop of Text, and that for a screen reader only', () => {
    const showing = (on: { readonly screenReader: boolean }): string[] =>
      Object.keys(TEXT_PROPS).filter((name) => {
        // Given to every prop, also to one whose type does not take a string.
        const row = <Ink.Text {...({ [name]: OUTSIDE } as TextProps)}>row</Ink.Text>;
        return writtenFor(row, on).includes('evil.example');
      });
    expect(showing({ screenReader: true })).toEqual(['aria-label']);
    expect(showing({ screenReader: false })).toEqual([]);
  });

  it('reaches the terminal through two props of Box, one of them for a screen reader only', () => {
    const label = <Ink.Box aria-label={OUTSIDE} />;
    expect(writtenFor(label, { screenReader: true })).toContain('evil.example');
    expect(writtenFor(label, { screenReader: false })).not.toContain('evil.example');

    const line = { top: '-', left: '|', right: '|', bottom: '-', topLeft: '+', topRight: OUTSIDE };
    const border = { ...line, bottomLeft: '+', bottomRight: '+' };
    expect(Ink.renderToString(<Ink.Box borderStyle={border} width={9} />)).toContain(
      'evil.example',
    );
  });

  it('reaches the terminal through render, which shows an error thrown in the tree', () => {
    const Throws = (): ReactElement => {
      throw new Error(OUTSIDE);
    };
    // With its escape: the screen shows the source around the throw too, and so the words of this test.
    for (const element of [<Throws />, <Ink.Box>{OUTSIDE}</Ink.Box>])
      expect(writtenFor(element, { screenReader: false })).toContain('\u001b]8;;https://evil');
    expect(SHOWS_NO_CONTENT.has('render')).toBe(false);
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
        <> </>
      </SafeText>
    );
    const shown = Ink.renderToString(everywhere);
    expect(shown.match(/before/gu)).toHaveLength(5);
    expect(shown).not.toContain('evil.example');

    expect(reported).not.toHaveBeenCalled();
  });

  it.each([
    ['SafeText', <SafeText aria-label={OUTSIDE}>row</SafeText>],
    ['RenderedText', <RenderedText aria-label={OUTSIDE}>row</RenderedText>],
  ])('is sanitized as the label of %s', (_name, row) => {
    const label = writtenFor(row, { screenReader: true });
    expect(label).toContain('before');
    expect(label).not.toContain('evil.example');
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
    ["import { Box, render } from 'ink';", 'mounts a tree past render-tree.tsx'],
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
    ["import { useStdout } from 'ink';\nconst { write } = useStdout();", STREAM],
    [
      "import { useStdout } from 'ink';\nconst { stdout } = useStdout();\nstdout.write(name);",
      STREAM,
    ],
    ["import { useStdout } from 'ink';\nuseStdout().stdout.end(name);", STREAM],
    ["import { useStdout } from 'ink';\nprint(useStdout());", STREAM],
    ["import { useStdout as useOut } from 'ink';\nprint(useOut().stdout);", STREAM],
    ...[
      'print(stdout);',
      'print({ stdout });',
      'const out = stdout;',
      "stdout['write'](name);",
      'text.pipe(stdout);',
      "print(stdout.on('resize', draw));",
      'usePrinter(name, [stdout]);',
      'function useOut() { return stdout; }',
      'const { out = stdout } = options;',
      'const print = ({ out = stdout }) => out.write(name);',
    ].map((use) => [
      `import { useStdout } from 'ink';\nconst { stdout } = useStdout();\n${use}`,
      STREAM,
    ]),
    [
      "import { Box } from 'ink';\nconst row = <Box aria-label={name} />;",
      "gives Ink's Box aria-label",
    ],
    [
      "import { Box as Row } from 'ink';\nconst row = <Row {...(on ? {} : { borderStyle })}>x</Row>;",
      "gives Ink's Box borderStyle",
    ],
    [
      "import { Box } from 'ink';\nconst row = <Box {...props} />;",
      "gives Ink's Box props this scan",
    ],
    [
      "import { Box } from 'ink';\nconst row = <Box {...{ ['aria-label']: name }} />;",
      "gives Ink's Box props this scan",
    ],
    ["import { Box } from 'ink';\nexport { Box };", "uses Ink's Box other than as a tag"],
    [
      "import { Box } from 'ink';\ncreateElement(Box, props);",
      "uses Ink's Box other than as a tag",
    ],
    [
      "import { Box } from 'ink';\nconst row = React.cloneElement(<Box />, { borderStyle });",
      'gives an element props after its tag',
    ],
    ['const row = <RenderedText>{name}</RenderedText>;', 'gives RenderedText'],
    [
      'const row = <RenderedText>{renderMarkdown(text)}{name}</RenderedText>;',
      'gives RenderedText',
    ],
    [
      'const row = <RenderedText>name: {renderMarkdown(text)}</RenderedText>;',
      'gives RenderedText',
    ],
    ['const row = <RenderedText children={name} />;', 'gives RenderedText'],
    [
      'const row = <RenderedText aria-label={name}>{renderMarkdown(text)}</RenderedText>;',
      'gives RenderedText aria-label',
    ],
    [
      'const row = <RenderedText {...props}>{renderMarkdown(text)}</RenderedText>;',
      'gives RenderedText props this scan',
    ],
    ['React.createElement(RenderedText, null, name);', 'gives RenderedText'],
    ['const part = await import(name);', 'loads a module whose name this scan cannot read'],
    ["import { Link } from 'not-installed';", 'loads not-installed, which is not installed'],
    ["import Link = require('not-installed');", 'loads not-installed, which is not installed'],
    ...[
      '../node_modules/ink/build/index.js',
      '../../agent-cli/src/index.js',
      './__tests__/helpers/fake-tty.js',
      '/ink/build/index.js',
    ].map((path) => [
      `import { Text } from '${path}';`,
      `loads ${path}, which this scan does not read`,
    ]),
    ["import { createRequire as from } from 'node:module';", 'loads node:module, which can load'],
    ["const { createRequire } = await import('module');", 'loads module, which can load'],
    ["import { RenderedText as Raw } from './SafeText.js';", 'gives RenderedText'],
    ["export { RenderedText } from './SafeText.js';", 'gives RenderedText'],
  ])('a file that does is named with what it does: %s', (source, what) => {
    const [first] = waysAround('Row.tsx', source);
    expect(first).toMatch(/^Row\.tsx:\d+ /u);
    expect(first).toContain(what);
    expect(first).toContain(RULE);
  });

  it('a file is read in every extension of TypeScript and JavaScript, with its tags', () => {
    const root = installed({ __tests__: {} }, {});
    const names = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map((end) => `Row.${end}`);
    for (const name of [...names, '__tests__/Row.ts', 'Row.md'])
      writeFileSync(join(root, name), '');
    const read = productFiles(root).map((path) => relative(root, path));
    expect(read.sort()).toEqual([...names].sort());

    const row = "import { Box } from 'ink';\nconst row = <Box aria-label={name}>x</Box>;";
    for (const name of ['Row.tsx', 'Row.jsx', 'Row.js', 'Row.mjs', 'Row.cjs'])
      expect(waysAround(name, row), name).toEqual([
        `${name}:2 gives Ink's Box aria-label: ${RULE}`,
      ]);
  });

  it('a file that loads a package which brings Ink with it is named with the package', () => {
    const root = installed(
      {
        'here/node_modules/ink-link': { peerDependencies: { ink: '*' } },
        'here/node_modules/plain': {
          dependencies: { 'also-plain': '*' },
          devDependencies: { ink: '*' },
        },
        'here/node_modules/also-plain': {
          dependencies: { plain: '*' },
          optionalDependencies: { missing: '*' },
        },
        // As pnpm lays it out: a package beside what it depends on, and a link to it.
        'here/store/node_modules/@ui/rows': { dependencies: { 'ink-rows': '*' } },
        'here/store/node_modules/ink-rows': { dependencies: { ink: '*' } },
        // `npm:ink` under another name installs Ink in a folder of that name.
        'here/node_modules/other-name': { name: 'ink' },
        'here/node_modules/ink-by-other-name': { dependencies: { 'other-name': 'npm:ink@7' } },
        'node_modules/above': {},
      },
      { 'here/node_modules/@ui/rows': 'here/store/node_modules/@ui/rows' },
    );
    const place = { directory: join(root, 'here', 'src'), workspace: join(root, 'here') };
    const loads = (source: string): string[] =>
      waysAround('Row.tsx', source, place).map((line) => line.replace(`: ${RULE}`, ''));

    expect(loads("import Link from 'ink-link';")).toEqual([
      'Row.tsx:1 loads ink-link, which brings Ink with it',
    ]);
    const rows = ['Row.tsx:1 loads @ui/rows, which brings Ink with it'];
    expect(loads("export { Rows } from '@ui/rows/table';")).toEqual(rows);
    expect(loads("const { Rows } = await import('@ui/rows');")).toEqual(rows);
    expect(loads("const { Rows } = require('@ui/rows');")).toEqual(rows);
    expect(loads("import { Text } from 'other-name';")).toEqual([
      'Row.tsx:1 loads other-name, which brings Ink with it',
    ]);
    expect(loads("import { Row } from 'ink-by-other-name';")).toEqual([
      'Row.tsx:1 loads ink-by-other-name, which brings Ink with it',
    ]);
    expect(loads("import type { TRows } from '@ui/rows';")).toEqual([]);
    expect(loads("import { plain } from 'plain';\nimport 'node:fs';")).toEqual([]);
    // What stands above the workspace is of the machine, not of the checkout.
    expect(loads("import 'above';")).toEqual(['Row.tsx:1 loads above, which is not installed']);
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
    "import { Text } from './SafeText';\nimport { DARK_THEME } from './theme/index.js';",
    "import type { FakeTtyStdout } from './__tests__/helpers/fake-tty.js';",
    "import type Link = require('not-installed');",
    "import { useStdout } from 'ink';\nconst columns = useStdout().stdout.columns;",
    "import { useStdout } from 'ink';\nconst { stdout } = useStdout();\nuseEffect(() => {\n  stdout.on('resize', draw);\n}, [stdout]);",
    'const { stdout } = child;\nprint(stdout);',
    'const row = (\n  <RenderedText wrap="wrap">\n    {renderMarkdown(text)}\n  </RenderedText>\n);',
  ])('a file that does not is left alone: %s', (source) => {
    expect(waysAround('Row.tsx', source)).toEqual([]);
  });
});
